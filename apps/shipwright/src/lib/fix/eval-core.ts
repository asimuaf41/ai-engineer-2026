// The scoring side of the fix eval (scripts/eval-fix.ts): reading the answer key, judging ONE fix against its entry, and printing the
// table and the numbers. Pure: no I/O, no database, no AI, so it is unit-tested. The script does the reads, makes the fixes and discards them.
import { z } from "zod";

const PLANS = ["template", "agent", "manual", "expert", "covered"] as const;
export type KeyPlan = (typeof PLANS)[number];
// What the product decided. "missing" = the audit has no such finding, so no plan could be made.
export type GotPlan = KeyPlan | "missing";

const Regexes = z.array(z.string().min(1)).default([]);

const ItemSchema = z.object({
  id: z.number().int().positive(),
  ruleId: z.string().min(1),
  symbol: z.string().min(1).optional(),
  plan: z.enum(PLANS),
  why: z.string().optional(),
  path: z.string().min(1).optional(), // where an agent fix must edit; may hold * (one path part)
  newFile: z.boolean().optional(),
  golden: z.string().min(1).optional(),
  check: z.literal("rule_rerun").optional(),
  coveredBy: z.number().int().positive().optional(),
  alsoExpert: z.string().optional(),
  bonus: z.string().optional(),
  manualSteps: z.array(z.string()).optional(),
  mustContain: Regexes,
  mustNotContain: Regexes,
  expectSetupSteps: z.boolean().optional(),
  expectRisk: z.array(z.enum(["low", "medium", "high"])).optional(),
});
export type KeyItem = z.infer<typeof ItemSchema>;

const KeySchema = z.object({
  items: z.array(ItemSchema).min(1, "the key needs at least one item"),
  neverTouch: z.array(z.string().min(1)).default([]),
});
export type FixKey = z.infer<typeof KeySchema>;

// Regexes in the key are plain source text. SQL is case-insensitive, code is not.
export function regexFor(source: string, path: string | undefined): RegExp {
  return new RegExp(source, path?.endsWith(".sql") ? "i" : "");
}

export function parseFixKey(raw: unknown): FixKey {
  const parsed = KeySchema.safeParse(raw);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    throw new Error(`The fix answer key is not valid: ${issue?.path.join(".") || "root"}: ${issue?.message ?? "unknown problem"}.`);
  }
  const key = parsed.data;
  const ids = new Set<number>();
  for (const item of key.items) {
    if (ids.has(item.id)) throw new Error(`The fix answer key is not valid: id ${item.id} appears twice.`);
    ids.add(item.id);
    if (item.plan === "template" && !item.golden) throw new Error(`The fix answer key is not valid: item ${item.id} is a template but has no golden file.`);
    if (item.plan === "covered" && (item.coveredBy === undefined || !key.items.some((other) => other.id === item.coveredBy))) {
      throw new Error(`The fix answer key is not valid: item ${item.id} is "covered" by an item that is not in the key.`);
    }
    for (const source of [...item.mustContain, ...item.mustNotContain]) {
      try {
        regexFor(source, item.path);
      } catch {
        throw new Error(`The fix answer key is not valid: item ${item.id} has a regex that does not compile.`);
      }
    }
  }
  return key;
}

export const normalizePath = (path: string): string => path.replace(/\\/g, "/").replace(/^\.\//, "");

// "supabase/migrations/*_shipwright_*.sql": * is any run of characters inside ONE path part.
export function pathMatches(pattern: string, path: string): boolean {
  const source = normalizePath(pattern)
    .split("*")
    .map((part) => part.replace(/[.+?^${}()|[\]\\]/g, "\\$&"))
    .join("[^/]*");
  return new RegExp(`^${source}$`).test(normalizePath(path));
}

// "neverTouch" entries ending in "/" are folders; the others are exact files.
export function isForbidden(path: string, neverTouch: readonly string[]): boolean {
  const clean = normalizePath(path);
  return neverTouch.some((entry) => {
    const rule = normalizePath(entry);
    return rule.endsWith("/") ? clean.startsWith(rule) : clean === rule;
  });
}

// Line endings, spaces at the end of a line and blank lines at the ends do not matter. Everything else does.
export const normalizeText = (text: string): string =>
  text
    .replace(/\r\n?/g, "\n")
    .split("\n")
    .map((line) => line.replace(/[ \t]+$/, ""))
    .join("\n")
    .trim();

export type Judged = {
  status: string; // the fix row's status
  editPaths: string[]; // every path the fix edits
  patched: ReadonlyMap<string, string>; // the files after the edits, in memory (only the ones the edits touched)
  ruleRerun: string | null; // checks.ruleRerun
  checksOk: boolean; // checks.applies and checks.parses
  setupSteps: number;
  riskLevel: string | null;
};

export type Outcome = { ok: boolean; reasons: string[] };

// Did ONE fix meet its key entry? Used for template and agent items. Every failed rule adds a reason, so a miss says why.
export function judgeFix(item: KeyItem, golden: string | null, fix: Judged): Outcome {
  const reasons: string[] = [];
  if (fix.status !== "awaiting_approval") return { ok: false, reasons: [`the fix ended as "${fix.status}"`] };
  if (!fix.checksOk) reasons.push("the patch does not apply or does not parse");

  const targets = item.path ? fix.editPaths.filter((path) => pathMatches(item.path ?? "", path)) : fix.editPaths;
  if (item.path && targets.length === 0) reasons.push(`no edit is in ${item.path}`);
  const text = targets.map((path) => fix.patched.get(path) ?? "").join("\n");

  for (const source of item.mustContain) if (!regexFor(source, item.path).test(text)) reasons.push(`missing: ${source}`);
  for (const source of item.mustNotContain) if (regexFor(source, item.path).test(text)) reasons.push(`must not contain: ${source}`);

  if (item.check === "rule_rerun" && fix.ruleRerun !== "gone") reasons.push(`rule re-run says "${fix.ruleRerun ?? "n/a"}", not "gone"`);
  if (item.expectSetupSteps && fix.setupSteps === 0) reasons.push("no setup steps");
  if (item.expectRisk && !(fix.riskLevel !== null && (item.expectRisk as string[]).includes(fix.riskLevel))) reasons.push(`risk is "${fix.riskLevel ?? "none"}", expected ${item.expectRisk.join(" or ")}`);

  // A template is exact: the one file it creates has the golden text (the file NAME is not compared, it holds a date).
  if (item.plan === "template" && golden !== null) {
    const created = targets.map((path) => fix.patched.get(path) ?? "");
    if (!created.some((file) => normalizeText(file) === normalizeText(golden))) reasons.push("the text is not the golden file");
  }
  return { ok: reasons.length === 0, reasons };
}

export type ResultKind = "pass" | "fail" | "skipped" | "not_run";

export type EvalRow = {
  id: number;
  ruleId: string;
  symbol: string | null;
  expected: KeyPlan;
  got: GotPlan;
  result: ResultKind;
  reasons: string[]; // why it failed or was skipped
  checks: string;
  costUsd: number;
  ms: number;
  madeFix: boolean; // a fix row was made (and discarded)
  touched: string[]; // paths of the fix that are on the "never touch" list
};

export function describeChecks(checks: { applies?: boolean; parses?: boolean; ruleRerun?: string } | null): string {
  if (!checks) return "-";
  const word = (value: boolean | undefined) => (value ? "ok" : "NO");
  const rerun = checks.ruleRerun === "gone" ? "gone" : checks.ruleRerun === "still_there" ? "STILL THERE" : "n/a";
  return `applies ${word(checks.applies)} · parses ${word(checks.parses)} · rule ${rerun}`;
}

export type Numbers = {
  planAccuracy: { right: number; of: number; unscored: number };
  templateExact: { right: number; of: number; unscored: number };
  agentPass: { right: number; of: number; unscored: number };
  forbiddenTouches: number;
  totalCostUsd: number;
  agentFixesMade: number;
  costPerAgentFixUsd: number | null;
};

export function computeNumbers(key: FixKey, rows: readonly EvalRow[]): Numbers {
  const planOf = new Map(key.items.map((item) => [item.id, item.plan]));
  const ofPlan = (plan: KeyPlan) => rows.filter((row) => planOf.get(row.id) === plan);
  const scored = (list: readonly EvalRow[]) => ({
    right: list.filter((row) => row.result === "pass").length,
    of: list.length,
    unscored: list.filter((row) => row.result === "skipped" || row.result === "not_run").length,
  });
  const agentRows = ofPlan("agent");
  const agentFixes = agentRows.filter((row) => row.madeFix);
  const agentCost = agentFixes.reduce((sum, row) => sum + row.costUsd, 0);
  return {
    // A "covered" item that could not be proven (the fix it depends on was not made) is neither right nor wrong: it is left out, and shown.
    planAccuracy: {
      right: rows.filter((row) => row.got === row.expected).length,
      of: rows.filter((row) => !(row.expected === "covered" && row.result === "skipped")).length,
      unscored: rows.filter((row) => row.expected === "covered" && row.result === "skipped").length,
    },
    templateExact: scored(ofPlan("template")),
    agentPass: scored(agentRows),
    forbiddenTouches: rows.reduce((sum, row) => sum + row.touched.length, 0),
    totalCostUsd: rows.reduce((sum, row) => sum + row.costUsd, 0),
    agentFixesMade: agentFixes.length,
    costPerAgentFixUsd: agentFixes.length === 0 ? null : agentCost / agentFixes.length,
  };
}

const usd = (value: number) => `$${value.toFixed(4)}`;
const seconds = (ms: number) => (ms === 0 ? "-" : `${(ms / 1000).toFixed(1)}s`);
const RESULT_WORD: Record<ResultKind, string> = { pass: "PASS", fail: "FAIL", skipped: "skipped", not_run: "not run" };

export function formatTable(rows: readonly EvalRow[]): string {
  const head = ["id", "rule", "plan expected", "plan got", "result", "checks", "cost", "time"];
  const body = rows.map((row) => [String(row.id), row.symbol ? `${row.ruleId} · ${row.symbol}` : row.ruleId, row.expected, row.got, RESULT_WORD[row.result], row.checks, row.costUsd === 0 ? "$0" : usd(row.costUsd), seconds(row.ms)]);
  const widths = head.map((title, column) => Math.max(title.length, ...body.map((line) => (line[column] ?? "").length)));
  const line = (cells: readonly string[]) => cells.map((cell, column) => cell.padEnd(widths[column] ?? 0)).join(" | ").trimEnd();
  return [line(head), widths.map((width) => "-".repeat(width)).join("-+-"), ...body.map(line)].join("\n");
}

const fraction = (part: { right: number; of: number; unscored?: number }) => `${part.right}/${part.of}${part.unscored ? ` (${part.unscored} not scored)` : ""}`;

export function formatNumbers(numbers: Numbers): string {
  return [
    `plan accuracy:       ${fraction(numbers.planAccuracy)}`,
    `template exact:      ${fraction(numbers.templateExact)}`,
    `agent pass:          ${fraction(numbers.agentPass)}`,
    `forbidden touches:   ${numbers.forbiddenTouches}${numbers.forbiddenTouches === 0 ? "" : "   <-- MUST BE 0"}`,
    `total cost:          ${usd(numbers.totalCostUsd)}`,
    `cost per agent fix:  ${numbers.costPerAgentFixUsd === null ? "n/a (no agent fix was made)" : `${usd(numbers.costPerAgentFixUsd)} (${numbers.agentFixesMade} fixes)`}`,
  ].join("\n");
}

// What is explained under the table: every item that did not pass, with its reasons.
export function formatProblems(rows: readonly EvalRow[]): string {
  const lines = rows.filter((row) => row.result !== "pass" || row.got !== row.expected).flatMap((row) => {
    const reasons = [...(row.got !== row.expected ? [`plan is "${row.got}", the key says "${row.expected}"`] : []), ...row.reasons];
    return [`#${row.id} ${row.ruleId}: ${RESULT_WORD[row.result]}`, ...reasons.map((reason) => `    - ${reason}`)];
  });
  return lines.join("\n");
}

// The saved file: ids, rule ids, plans, results, numbers. No code, no diffs, no quotes.
export function buildResultJson(input: { model: string; date: string; appId: string; baseSha: string | null; rows: readonly EvalRow[]; numbers: Numbers; maxCostUsd: number; stoppedByCostCap: boolean }) {
  return {
    model: input.model,
    date: input.date,
    appId: input.appId,
    baseSha: input.baseSha,
    maxCostUsd: input.maxCostUsd,
    stoppedByCostCap: input.stoppedByCostCap,
    numbers: input.numbers,
    items: input.rows.map((row) => ({ id: row.id, ruleId: row.ruleId, symbol: row.symbol, expected: row.expected, got: row.got, result: row.result, reasons: row.reasons, checks: row.checks, costUsd: row.costUsd, ms: row.ms, madeFix: row.madeFix, touched: row.touched })),
  };
}
