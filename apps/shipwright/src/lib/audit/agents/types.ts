// Shapes shared by the audit agents (Day 16). Pure: types and constants only.
import type { LanguageModel } from "ai";
import type { auditProviderOptionsFor } from "@repo/ai/audit-options";
import type { UsageLike } from "../../ai/audit-models-core.ts";
import type { Area } from "../catalog.ts";
import type { Finding } from "../schema.ts";
import type { AuditChunkRow, CodeFileRow } from "../rules/types.ts";

export type SpecialistLimits = {
  // Named stepLimit on purpose: the house-rules hook blocks the old AI SDK 5/6 option name. The value goes to isStepCount().
  stepLimit: number; // model calls (each can call several tools)
  maxFindings: number;
  maxCostUsd: number;
  timeoutMs: number; // for the whole run
};

export const DEFAULT_LIMITS: SpecialistLimits = { stepLimit: 14, maxFindings: 12, maxCostUsd: 0.6, timeoutMs: 200_000 };

export type SpecialistConfig = {
  area: Area;
  prompt: { version: string; text: string };
  limits: SpecialistLimits;
};

// Summed over all steps of one run. Fits UsageLike, so costOf can price it.
export type AgentUsage = {
  inputTokens: number; // total, cache reads and writes included
  outputTokens: number;
  inputTokenDetails: { noCacheTokens: number; cacheReadTokens: number; cacheWriteTokens: number };
};

export type AgentResult = {
  area: Area;
  status: "succeeded" | "failed";
  findings: Finding[];
  dropped: number; // drafts given up after 2 failed citations, plus drafts refused over the limit
  steps: number;
  usage: AgentUsage;
  costUsd: number;
  promptVersion: string;
  model: string;
  injectionNoticed: boolean;
  summary: string | null; // what the model said in finish(), if it called it
  error?: string; // plain English, safe to show to a member
  retryAfterS?: number | null; // present only when the provider was busy (429, 5xx...): trying again later can work. null = no hint given
};

// What the agent needs from outside. The real ones are searchCode (code-index/search.ts) and readLines (audit/db.ts); tests pass in-memory ones.
export type SearchHitLite = { path: string; symbol: string | null; startLine: number; endLine: number; snippet: string };
export type AgentDeps = {
  searchCode(input: { orgId: string; appId: string; query: string; limit?: number }): Promise<{ hits: SearchHitLite[] }>;
  readLines(input: { orgId: string; indexId: string; path: string; from: number; to: number }): Promise<{ lines: { n: number; text: string }[]; total: number | null }>;
};

export type SpecialistInputs = {
  orgId: string;
  appId: string;
  indexId: string;
  files: CodeFileRow[];
  chunksByPath: Map<string, AuditChunkRow[]>;
  ruleFindings: Finding[]; // what runRules found (all areas): shown to the agent as leads, never re-reported
};

export type AuditProviderOptions = ReturnType<typeof auditProviderOptionsFor>;

export type RunOptions = {
  model: LanguageModel;
  modelId: string;
  // Only the eval sets this (our own golden repos): it lets the trace keep the prompt and the answer. Default: nothing is recorded.
  isEval?: boolean | undefined;
  providerOptions: AuditProviderOptions;
  costOf: (usage: UsageLike) => number;
  deps: AgentDeps;
  abortSignal?: AbortSignal | undefined;
  // Called with the dollars of each model step as it ends (the audit adds them up across agents).
  onStepCost?: ((usd: number) => void) | undefined;
};
