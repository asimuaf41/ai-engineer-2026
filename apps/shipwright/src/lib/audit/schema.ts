// The shape of a finding. Pure (zod + node:crypto only).
//  - findingDraftSchema(area): what the AI model must return for one problem. Every field's .describe() is written FOR THE MODEL.
//  - Finding: the normalized row we save (snake_case, the columns of the findings table).
//  - fingerprint(): the same problem gets the same id on every scan, even when its line moves.
import type { Severity } from "@repo/ai/shared";
import { createHash } from "node:crypto";
import { z } from "zod";
import { RULES, ruleIdsFor, type Area, type Detector, type RuleId } from "./catalog.ts";

// Same list as SEVERITIES in @repo/ai/shared. It is repeated here (not imported) because that package's files can't be loaded by the
// plain Node test runner. The line below fails type-checking if the two ever differ, in either direction.
const SEVERITIES = ["critical", "high", "medium", "low"] as const;
type SameSeverities = [Severity] extends [(typeof SEVERITIES)[number]] ? ([(typeof SEVERITIES)[number]] extends [Severity] ? true : never) : never;
export const severitiesMatchShared: SameSeverities = true; // exported only so the compile-time check above is never "unused"

export const CONFIDENCES = ["high", "medium", "low"] as const;
export type Confidence = (typeof CONFIDENCES)[number];

export function findingDraftSchema<A extends Area>(area: A) {
  return z.object({
    ruleId: z.enum(ruleIdsFor(area)).describe(`The rule this problem belongs to. Use only ids of the ${area} area. Pick the "*.other" id only if no named rule fits.`),
    severity: z.enum(SEVERITIES).describe("How bad it is: critical = exploitable now or loses money/data, high = serious, medium = should fix soon, low = minor."),
    confidence: z.enum(CONFIDENCES).describe("How sure you are, from the code you saw: high = clearly there, medium = likely, low = a guess. Never claim high without evidence."),
    title: z.string().min(8).max(90).describe("A short plain-English headline, for example 'Webhook accepts calls without checking the signature'. No jargon, no file names."),
    summary: z.string().min(40).max(600).describe("2-4 sentences for a non-technical founder: what could happen and why it matters. Say what, not how to code it."),
    fixHint: z.string().max(400).describe("One or two sentences on how to fix it, in plain English. Empty if you do not know."),
    evidence: z
      .object({
        path: z.string().max(300).describe("The file path exactly as given to you, for example 'src/app/api/stripe/route.ts'."),
        startLine: z.int().positive().describe("First line of the code that shows the problem (1-based)."),
        endLine: z.int().positive().describe("Last line of that code (1-based, not before startLine)."),
        quote: z.string().min(3).max(400).describe("The exact code from the file that shows the problem, copied, not rewritten."),
      })
      .refine((evidence) => evidence.endLine >= evidence.startLine, { message: "endLine must not be before startLine", path: ["endLine"] })
      .describe("Proof from the code you were given. A finding without evidence is not accepted."),
  });
}

export type FindingDraft<A extends Area = Area> = z.infer<ReturnType<typeof findingDraftSchema<A>>>;

// The row we save. Same names as the findings table columns.
export type Finding = {
  rule_id: RuleId;
  area: Area;
  severity: Severity;
  title: string;
  summary: string;
  file_path: string;
  line: number;
  end_line: number;
  symbol: string | null;
  fingerprint: string;
  detector: Exclude<Detector, "both">; // who actually found this one
  confidence: Confidence;
  fix_hint: string;
  evidence: { summary: string; data: Record<string, unknown> };
};

// sha256 of "ruleId:path:symbol". The line is NOT part of it, so moving the code does not make a "new" finding.
export function fingerprint(input: { ruleId: RuleId; path: string; symbol?: string | null | undefined }): string {
  return createHash("sha256").update(`${input.ruleId}:${input.path}:${input.symbol ?? ""}`).digest("hex");
}

export const isRuleId = (value: string): value is RuleId => Object.hasOwn(RULES, value);
