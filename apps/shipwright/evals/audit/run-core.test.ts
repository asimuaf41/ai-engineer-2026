import assert from "node:assert/strict";
import { test } from "node:test";
import { AUDIT_MODEL_IDS } from "@repo/ai/models";
import { areaTable, caseRows, exitCodeFor, formatRun, parseOptions, refusal, UsageError, type AgentCost } from "./run-core.ts";
import { SOURCES } from "./score.ts";

const repos = ["vibe-notes", "clean-crm", "promptly"];

test("the area table: each source with its model, cost per audit, and the repos whose hits changed between repeats", () => {
  const row = (repo: string, attempt: number, tp: number) => ({ source: "security" as const, repo, attempt, tp, fp: 1, fn: 2 - tp, decoys_flagged: 0, details: [], dropped: 0, cost_usd: 0.02, duration_ms: 1 });
  const { models } = parseOptions(["--models", "security=sonnet"], repos);
  const last = areaTable([row("a", 1, 2), row("a", 2, 1), row("b", 1, 1), row("b", 2, 1)], models).split("\n").at(-1)!;
  assert.deepEqual(last.split(/\s+/), [AUDIT_MODEL_IDS.sonnet, "+", AUDIT_MODEL_IDS.haiku, "security","0.625", "0.556", "0", "0.0200", "1"]);
});

test("options: the defaults are a full run, haiku everywhere, 1 repeat, $5, all repos", () => {
  const options = parseOptions([], repos);
  assert.deepEqual([options.mode, options.repeats, options.budgetUsd, options.repos, options.baseline, options.allowRemote], ["full", 1, 5, repos, false, false]);
  assert.deepEqual(new Set(Object.values(options.models)), new Set(["haiku"]));
});

test("options: models per agent, the rest stay haiku", () => {
  const { models } = parseOptions(["--", "--models", "security=sonnet,rls=opus"], repos);
  assert.deepEqual([models.security, models.rls, models.performance], ["sonnet", "opus", "haiku"]);
});

test("options: bad values are refused", () => {
  const bad = [["--mode", "fast"], ["--models", "security=gpt"], ["--models", "nope=haiku"], ["--repeats", "4"], ["--repeats", "1.5"], ["--budget", "21"], ["--budget", "0"], ["--budget", "lots"], ["--repos", "other"], ["--baseline", "--repos", "promptly"], ["--label", " "], ["--what"]];
  for (const argv of bad) assert.throws(() => parseOptions(argv, repos), UsageError, argv.join(" "));
});

test("guard: production is refused, and a remote database needs --allow-remote", () => {
  const local = "http://127.0.0.1:54321";
  const remote = "https://abcdefgh.supabase.co";
  assert.equal(refusal({ nodeEnv: undefined, databaseUrl: local, allowRemote: false }), null);
  assert.match(refusal({ nodeEnv: undefined, databaseUrl: remote, allowRemote: false })!, /--allow-remote/);
  assert.equal(refusal({ nodeEnv: undefined, databaseUrl: remote, allowRemote: true }), null);
  assert.match(refusal({ nodeEnv: "production", databaseUrl: local, allowRemote: true })!, /production/);
  assert.match(refusal({ nodeEnv: undefined, databaseUrl: undefined, allowRemote: true })!, /missing/);
});

const scores = SOURCES.map((source) => ({ source, tp: 1, fp: 0, fn: 0, decoys_flagged: 0, details: [] as string[] }));
const agent = (name: string, costUsd: number, status = "succeeded"): AgentCost => ({ agent: name, status, costUsd, dropped: 1, durationMs: 1000 });
const agents = [agent("security", 0.01), agent("rls", 0.02), agent("performance", 0.03), agent("ai_cost", 0.04, "failed"), agent("supabase_config", 0.05)];

test("case rows: each source gets its agent's money; the settings agent's goes to security", () => {
  const rows = caseRows({ repo: "promptly", attempt: 2, scores, agents, notes: ["audit failed"], rulesOnly: false, rulesMs: 0 });
  assert.deepEqual(rows.map((row) => [row.source, row.cost_usd, row.dropped]), [["rules", 0, 0], ["security", 0.06, 2], ["rls", 0.02, 1], ["performance", 0.03, 1], ["ai_cost", 0.04, 1]]);
  assert.equal(Math.round(rows.reduce((sum, row) => sum + row.cost_usd, 0) * 100), 15); // nothing is lost from the budget
  assert.deepEqual(rows[0]!.details, ["audit failed"]);
  assert.deepEqual(rows[4]!.details, ["ai_cost failed"]);
});

test("case rows: a rules run saves only the rules row, and it costs nothing", () => {
  const rows = caseRows({ repo: "promptly", attempt: 1, scores, agents: [], notes: [], rulesOnly: true, rulesMs: 12 });
  assert.deepEqual(rows.map((row) => [row.source, row.cost_usd, row.duration_ms]), [["rules", 0, 12]]);
});

test("report: the gate's reasons are printed, and the exit code follows the gate", () => {
  const summary = { audits: 1, tp: 1, fp: 0, fn: 0, recall: 1, precision: null, falseAlarmsPerAudit: 0, decoysFlagged: 0, costUsd: 0, costPerAudit: 0, flaky: 0, bySource: [], byRepo: [] };
  const text = formatRun(summary, { pass: false, reasons: ["Recall fell from 1 to 0.5."], baselineId: "x" });
  assert.match(text, /gate: FAILED\n {2}Recall fell/);
  assert.equal(exitCodeFor({ pass: false, reasons: [], baselineId: null }), 1);
  assert.equal(exitCodeFor({ pass: true, reasons: [], baselineId: null }), 0);
});
