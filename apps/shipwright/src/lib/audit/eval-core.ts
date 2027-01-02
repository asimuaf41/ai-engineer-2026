// The scoring side of the audit eval (scripts/eval-audit.ts): reading the answer key, comparing it with the findings of one scan,
// and printing the report. Pure: no I/O, so it is unit-tested. The script does the database reads and writes the result file.
import { z } from "zod";
import { AREAS, RULES } from "./catalog.ts";

const SEVERITIES = ["critical", "high", "medium", "low"] as const;
const Detector = z.enum(["rule", "agent"]);

const KeySchema = z.object({
  expected: z
    .array(z.object({ id: z.number().int().positive(), ruleId: z.string().min(1), path: z.string().min(1), detector: Detector, severity: z.enum(SEVERITIES) }))
    .min(1, "the key needs at least one expected item")
    .superRefine((items, ctx) => {
      const ids = new Set<number>();
      const pairs = new Set<string>();
      items.forEach((item, index) => {
        const pair = `${item.ruleId}\u0000${item.path}`;
        if (ids.has(item.id) || pairs.has(pair)) ctx.addIssue({ code: "custom", path: [index], message: `duplicate expected item (id ${item.id}, ${item.ruleId} · ${item.path})` });
        ids.add(item.id);
        pairs.add(pair);
      });
    }),
  alsoAcceptable: z.array(z.object({ ruleId: z.string().min(1), path: z.string().min(1) })).default([]),
  // With a ruleId (golden set keys), only that rule on the file is forbidden.
  mustNotFlag: z.array(z.object({ path: z.string().min(1), ruleId: z.string().min(1).optional() })).default([]),
});

export type AnswerKey = z.infer<typeof KeySchema>;

export const normalizePath = (path: string): string => path.replace(/\\/g, "/").replace(/^\.\//, "");

export function parseAnswerKey(json: unknown): AnswerKey {
  const parsed = KeySchema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue ? issue.path.join(".") : "";
    throw new Error(`The answer key is not valid${where ? ` at ${where}` : ""}: ${issue?.message ?? "unknown problem"}. Expected: { "expected": [{ "id", "ruleId", "path", "detector", "severity" }], "alsoAcceptable": [{ "ruleId", "path" }], "mustNotFlag": [{ "path" }] }`);
  }
  return parsed.data;
}

// A finding of the scan, as the eval needs it (the script reads it from the findings table).
// "live" = found only by a live check (Day 17): it counts like any finding, but the answer key only expects "rule" or "agent".
export type EvalDetector = "rule" | "agent" | "live";
export type EvalFinding = { ruleId: string; area: string; severity: string; detector: EvalDetector; path: string | null; line: number | null; title: string };

export type EvalAgentRun = {
  agent: string;
  status: string;
  costUsd: number;
  promptVersion: string | null;
  model: string | null;
  steps: number;
  inputTokens: number;
  outputTokens: number;
  findingsCount: number;
  droppedCount: number;
};

export type Row = {
  id: number;
  ruleId: string;
  path: string;
  expectedDetector: "rule" | "agent";
  expectedSeverity: string;
  result: "found" | "area" | "missed"; // area = right file and area, different rule id ("half right")
  by: EvalDetector | null; // who actually reported it
  oursSeverity: string | null;
  areaRuleId: string | null; // the rule id that was reported instead
};

export type FalseAlarm = { ruleId: string; path: string | null; line: number | null; title: string; reason: "must_not_flag" | "matches_nothing" };

export type AuditReport = {
  rows: Row[];
  matched: number;
  total: number;
  recall: number;
  ruleRecall: { found: number; total: number };
  agentRecall: { found: number; total: number };
  areaRecall: { area: string; found: number; total: number }[]; // recall per area of the expected rule (security, rls, ..., supabase_config)
  areaMatches: number;
  precision: number | null; // null when the scan has no findings at all
  correct: number; // findings that match expected or alsoAcceptable (and are not on a must-not-flag path)
  findings: number;
  alsoAcceptableFound: number; // findings that matched an alsoAcceptable entry
  falseAlarms: FalseAlarm[];
  agents: EvalAgentRun[];
  costUsd: number;
  promptVersions: string[];
  models: string[];
};

const SEVERITY_RANK: Record<string, number> = { critical: 4, high: 3, medium: 2, low: 1 };
const keyOf = (ruleId: string, path: string | null) => `${ruleId}\u0000${path === null ? "" : normalizePath(path)}`;
const areaOfRule = (ruleId: string): string | null => (Object.hasOwn(RULES, ruleId) ? RULES[ruleId as keyof typeof RULES].area : null);
const round = (n: number, digits: number) => Math.round(n * 10 ** digits) / 10 ** digits;
// Text that came from a repository or a model: no control characters or terminal escape codes on the screen or in the file.
export const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f\u200b-\u200f\u2028-\u202e\u2066-\u2069\ufeff]/g, " ");

export function scoreAudit(key: AnswerKey, rawFindings: readonly EvalFinding[], rawAgentRuns: readonly EvalAgentRun[]): AuditReport {
  // Everything that came from a repository or a model is cleaned once, here, so nothing printed or saved can carry an escape code.
  const findings = rawFindings.map((finding) => ({ ...finding, ruleId: clean(finding.ruleId), path: finding.path === null ? null : clean(finding.path), title: clean(finding.title) }));
  const agentRuns = rawAgentRuns.map((run) => ({ ...run, agent: clean(run.agent), status: clean(run.status), promptVersion: run.promptVersion === null ? null : clean(run.promptVersion), model: run.model === null ? null : clean(run.model) }));
  const expectedKeys = new Set(key.expected.map((item) => keyOf(item.ruleId, item.path)));
  const acceptableKeys = new Set(key.alsoAcceptable.map((item) => keyOf(item.ruleId, item.path)));
  const isForbidden = (finding: EvalFinding) =>
    finding.path !== null && key.mustNotFlag.some((item) => normalizePath(item.path) === normalizePath(finding.path!) && (item.ruleId === undefined || item.ruleId === finding.ruleId));

  const rows: Row[] = key.expected.map((item) => {
    const path = normalizePath(item.path);
    const exact = findings
      .filter((finding) => !isForbidden(finding) && finding.ruleId === item.ruleId && finding.path !== null && normalizePath(finding.path) === path)
      .sort((a, b) => (a.detector === b.detector ? 0 : a.detector === "rule" ? -1 : 1));
    const base = { id: item.id, ruleId: item.ruleId, path, expectedDetector: item.detector, expectedSeverity: item.severity };
    const hit = exact[0];
    if (hit) return { ...base, result: "found", by: hit.detector, oursSeverity: hit.severity, areaRuleId: null };

    const area = areaOfRule(item.ruleId);
    const near = findings
      .filter((finding) => !expectedKeys.has(keyOf(finding.ruleId, finding.path))) // already an exact match for another item: not "half right" here
      .sort((a, b) => (a.detector === b.detector ? 0 : a.detector === "rule" ? -1 : 1))
      .find((finding) => !isForbidden(finding) && area !== null && finding.area === area && finding.path !== null && normalizePath(finding.path) === path && finding.ruleId !== item.ruleId);
    if (near) return { ...base, result: "area", by: near.detector, oursSeverity: near.severity, areaRuleId: near.ruleId };
    return { ...base, result: "missed", by: null, oursSeverity: null, areaRuleId: null };
  });

  const found = (detector: "rule" | "agent") => ({
    found: rows.filter((row) => row.expectedDetector === detector && row.result === "found").length,
    total: rows.filter((row) => row.expectedDetector === detector).length,
  });
  const matched = rows.filter((row) => row.result === "found").length;

  let correct = 0;
  let alsoAcceptableFound = 0;
  const falseAlarms: FalseAlarm[] = [];
  for (const finding of findings) {
    const alarm = (reason: FalseAlarm["reason"]) => falseAlarms.push({ ruleId: finding.ruleId, path: finding.path, line: finding.line, title: clean(finding.title), reason });
    if (isForbidden(finding)) {
      alarm("must_not_flag"); // the key's "must not flag" wins, even when the rule id looks expected
      continue;
    }
    const k = keyOf(finding.ruleId, finding.path);
    if (expectedKeys.has(k)) correct += 1;
    else if (acceptableKeys.has(k)) {
      correct += 1;
      alsoAcceptableFound += 1;
    } else alarm("matches_nothing");
  }

  const costUsd = round(agentRuns.reduce((sum, run) => sum + run.costUsd, 0), 4);
  return {
    rows,
    matched,
    total: rows.length,
    recall: rows.length === 0 ? 0 : matched / rows.length,
    ruleRecall: found("rule"),
    agentRecall: found("agent"),
    areaRecall: [...AREAS, "unknown"].flatMap((area) => {
      const mine = rows.filter((row) => (areaOfRule(row.ruleId) ?? "unknown") === area);
      return mine.length === 0 ? [] : [{ area, found: mine.filter((row) => row.result === "found").length, total: mine.length }];
    }),
    areaMatches: rows.filter((row) => row.result === "area").length,
    precision: findings.length === 0 ? null : correct / findings.length,
    correct,
    findings: findings.length,
    alsoAcceptableFound,
    falseAlarms,
    agents: [...agentRuns],
    costUsd,
    promptVersions: [...new Set(agentRuns.flatMap((run) => (run.promptVersion ? [run.promptVersion] : [])))].sort(),
    models: [...new Set(agentRuns.flatMap((run) => (run.model ? [run.model] : [])))].sort(),
  };
}

const pct = (n: number, d: number) => (d === 0 ? "n/a" : `${Math.round((n / d) * 100)}%`);
const pad = (value: string | number, width: number) => String(value).padEnd(width);
const MARK = { found: "✓ found", area: "~ area only", missed: "✗ missed" } as const;

function severityText(row: Row): string {
  if (row.oursSeverity === null) return `- → ${row.expectedSeverity}`;
  if (row.oursSeverity === row.expectedSeverity) return row.oursSeverity;
  const diff = (SEVERITY_RANK[row.oursSeverity] ?? 0) - (SEVERITY_RANK[row.expectedSeverity] ?? 0);
  return `${row.oursSeverity} → ${row.expectedSeverity} (${diff > 0 ? "higher" : "lower"})`;
}

// The table and the numbers, as plain text for the terminal.
export function formatReport(report: AuditReport): string {
  const lines: string[] = [];
  const item = (row: Row) => `${row.ruleId} · ${row.path}`;
  const itemWidth = Math.max(...report.rows.map((row) => item(row).length), 20);
  lines.push(`${pad("#", 3)} ${pad("expected item", itemWidth)}  ${pad("found?", 11)} ${pad("by", 6)} severity (ours → expected)`);
  lines.push(`${"-".repeat(3)} ${"-".repeat(itemWidth)}  ${"-".repeat(11)} ${"-".repeat(6)} ${"-".repeat(30)}`);
  for (const row of report.rows) {
    const note = row.result === "area" && row.areaRuleId ? ` (reported as ${row.areaRuleId})` : "";
    lines.push(`${pad(row.id, 3)} ${pad(item(row), itemWidth)}  ${pad(MARK[row.result], 11)} ${pad(row.by ?? "-", 6)} ${severityText(row)}${note}`);
  }

  lines.push("");
  lines.push(`recall:            ${report.matched}/${report.total} (${pct(report.matched, report.total)})`);
  lines.push(`  rule-detected:   ${report.ruleRecall.found}/${report.ruleRecall.total} (${pct(report.ruleRecall.found, report.ruleRecall.total)})`);
  lines.push(`  agent-detected:  ${report.agentRecall.found}/${report.agentRecall.total} (${pct(report.agentRecall.found, report.agentRecall.total)})`);
  lines.push("  by area:");
  for (const entry of report.areaRecall) lines.push(`  ${`${entry.area}:`.padEnd(17)}${entry.found}/${entry.total} (${pct(entry.found, entry.total)})`);
  lines.push(`area matches:      ${report.areaMatches} (right file and area, different rule id: half right, not counted in recall)`);
  lines.push(`precision:         ${report.precision === null ? "n/a (no findings)" : `${report.correct}/${report.findings} (${pct(report.correct, report.findings)})`}${report.alsoAcceptableFound > 0 ? `  [${report.alsoAcceptableFound} of them "also acceptable"]` : ""}`);
  lines.push(`false alarms:      ${report.falseAlarms.length}`);
  for (const alarm of report.falseAlarms) {
    const place = alarm.path ? `${alarm.path}${alarm.line ? `:${alarm.line}` : ""}` : "(no file)";
    lines.push(`  - ${alarm.ruleId} · ${place} · ${alarm.reason === "must_not_flag" ? "on a must-not-flag file" : "matches nothing in the key"} · ${alarm.title}`);
  }

  lines.push("");
  lines.push("agent        status     steps  findings dropped tokens in/out    cost");
  for (const run of report.agents) {
    lines.push(`${pad(run.agent, 12)} ${pad(run.status, 10)} ${pad(run.steps, 6)} ${pad(run.findingsCount, 8)} ${pad(run.droppedCount, 7)} ${pad(`${run.inputTokens}/${run.outputTokens}`, 15)} $${run.costUsd.toFixed(4)}`);
  }
  if (report.agents.length === 0) lines.push("(no agent runs for this scan)");
  lines.push(`total cost:        $${report.costUsd.toFixed(4)} (the rule checks are free)`);
  lines.push(`prompt versions:   ${report.promptVersions.join(", ") || "-"}`);
  lines.push(`model:             ${report.models.join(", ") || "-"}`);
  return lines.join("\n");
}
