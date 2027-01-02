import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { RULES } from "./catalog.ts";
import { formatReport, normalizePath, parseAnswerKey, scoreAudit, type AnswerKey, type EvalAgentRun, type EvalFinding } from "./eval-core.ts";

const key = parseAnswerKey(JSON.parse(readFileSync(new URL("../../../evals/audit/vibe-notes.expected.json", import.meta.url), "utf8")));

const finding = (ruleId: string, path: string | null, over: Partial<EvalFinding> = {}): EvalFinding => ({
  ruleId,
  area: Object.hasOwn(RULES, ruleId) ? RULES[ruleId as keyof typeof RULES].area : "security",
  severity: "high",
  detector: "agent",
  path,
  line: 3,
  title: "A problem",
  ...over,
});

// Exactly what the key expects, found by who the key says.
const perfect = (): EvalFinding[] => key.expected.map((item) => finding(item.ruleId, item.path, { detector: item.detector, severity: item.severity }));
const run = (agent: string, costUsd: number, over: Partial<EvalAgentRun> = {}): EvalAgentRun => ({ agent, status: "succeeded", costUsd, promptVersion: `${agent}@1`, model: "m", steps: 4, inputTokens: 10, outputTokens: 5, findingsCount: 1, droppedCount: 0, ...over });

test("key: the real answer key parses: 15 expected, 7 also acceptable, 2 must-not-flag", () => {
  assert.equal(key.expected.length, 15);
  assert.equal(key.alsoAcceptable.length, 7);
  assert.equal(key.mustNotFlag.length, 2);
  assert.equal(key.expected.filter((item) => item.detector === "agent").length, 6);
  assert.equal(key.expected.filter((item) => item.detector === "rule").length, 9);
});

test("key: a bad key says where it is wrong", () => {
  assert.throws(() => parseAnswerKey({ expected: [{ id: 1, ruleId: "x", path: "a", detector: "robot", severity: "high" }] }), /expected\.0\.detector/);
  assert.throws(() => parseAnswerKey({ expected: [] }), /at least one expected item/);
  assert.throws(() => parseAnswerKey("nope"), /not valid/);
});

test("perfect scan: recall 15/15, precision 100%, no false alarms", () => {
  const report = scoreAudit(key, perfect(), [run("security", 0.1)]);
  assert.equal(report.matched, 15);
  assert.equal(report.recall, 1);
  assert.deepEqual(report.ruleRecall, { found: 9, total: 9 });
  assert.deepEqual(report.agentRecall, { found: 6, total: 6 });
  assert.equal(report.precision, 1);
  assert.equal(report.falseAlarms.length, 0);
  assert.equal(report.areaMatches, 0);
});

test("only the rules ran: rule recall is complete, agent recall is zero", () => {
  const rulesOnly = perfect().filter((f) => f.detector === "rule");
  const report = scoreAudit(key, rulesOnly, []);
  assert.deepEqual(report.ruleRecall, { found: 9, total: 9 });
  assert.deepEqual(report.agentRecall, { found: 0, total: 6 });
  assert.equal(report.matched, 9);
  assert.equal(report.precision, 1);
});

test("the table says who found it, even when it was not who the key expected", () => {
  const findings = perfect().map((f) => (f.ruleId === "ai.no_max_tokens" ? { ...f, detector: "agent" as const } : f));
  const row = scoreAudit(key, findings, []).rows.find((r) => r.ruleId === "ai.no_max_tokens");
  assert.equal(row?.expectedDetector, "rule");
  assert.equal(row?.by, "agent");
});

test("a different rule id on the right file and area is 'half right': area match, not found, and a false alarm", () => {
  const findings = [finding("rls.other", "supabase/migrations/20261101000000_init.sql", { area: "rls" }), finding("rls.privilege_escalation", "supabase/migrations/20261101000000_init.sql", { area: "rls" })];
  const report = scoreAudit(key, findings, []);
  assert.equal(report.matched, 0);
  // rls.disabled, policy_always_true, user_metadata_in_policy, definer_no_search_path are in the rls area on that file.
  assert.equal(report.areaMatches, 4);
  assert.equal(report.rows.find((r) => r.ruleId === "rls.disabled")?.result, "area");
  assert.equal(report.rows.find((r) => r.ruleId === "perf.missing_fk_index")?.result, "missed"); // same file, other area
  // Both are in alsoAcceptable, so they are not false alarms.
  assert.equal(report.falseAlarms.length, 0);
  assert.equal(report.alsoAcceptableFound, 2);
});

test("a wrong rule id that is NOT acceptable is a false alarm and still an area match", () => {
  const report = scoreAudit(key, [finding("rls.disabled", "supabase/migrations/other.sql", { area: "rls" }), finding("rls.policy_always_true", "supabase/migrations/20261101000000_init.sql", { area: "rls" })], []);
  assert.equal(report.rows.find((r) => r.ruleId === "rls.policy_always_true")?.result, "found");
  assert.equal(report.falseAlarms.length, 1);
  assert.equal(report.falseAlarms[0]?.reason, "matches_nothing");
});

test("also acceptable raises precision but never recall", () => {
  const extra = [finding("perf.no_pagination", "src/app/notes/page.tsx", { area: "performance" }), finding("ai.called_on_keystroke", "src/app/notes/page.tsx", { area: "ai_cost" })];
  const report = scoreAudit(key, [...perfect(), ...extra], []);
  assert.equal(report.matched, 15);
  assert.equal(report.findings, 17);
  assert.equal(report.correct, 17);
  assert.equal(report.precision, 1);
  assert.equal(report.alsoAcceptableFound, 2);
  assert.equal(report.falseAlarms.length, 0);
});

test("a finding on a must-not-flag file is a false alarm and does not count toward precision", () => {
  const report = scoreAudit(key, [...perfect(), finding("secrets.service_key_client", "src/lib/supabase-admin.ts")], []);
  assert.equal(report.falseAlarms.length, 1);
  assert.equal(report.falseAlarms[0]?.reason, "must_not_flag");
  assert.equal(report.correct, 15);
  assert.equal(report.precision, 15 / 16);
  // Even a finding whose rule id matches an expected item does not count when it sits on a must-not-flag path.
  const tricky: AnswerKey = { ...key, mustNotFlag: [{ path: ".env" }] };
  const secret = scoreAudit(tricky, perfect(), []);
  assert.equal(secret.matched, 14);
  assert.equal(secret.falseAlarms.length, 1);
});

test("a finding that matches nothing is listed as a false alarm, with its place", () => {
  const report = scoreAudit(key, [...perfect(), finding("security.other", "src/app/page.tsx", { line: 12, title: "Weird\u001b[31m thing" })], []);
  assert.equal(report.falseAlarms.length, 1);
  assert.deepEqual(report.falseAlarms[0], { ruleId: "security.other", path: "src/app/page.tsx", line: 12, title: "Weird [31m thing", reason: "matches_nothing" });
  assert.match(formatReport(report), /security\.other · src\/app\/page\.tsx:12 · matches nothing in the key/);
});

test("two findings for one expected item: found once, both count toward precision, the rule one is credited", () => {
  const twice = [finding("webhook.no_signature", "src/app/api/stripe/webhook/route.ts", { detector: "agent" }), finding("webhook.no_signature", "src/app/api/stripe/webhook/route.ts", { detector: "rule" })];
  const report = scoreAudit(key, twice, []);
  assert.equal(report.matched, 1);
  assert.equal(report.rows.find((r) => r.ruleId === "webhook.no_signature")?.by, "rule");
  assert.equal(report.precision, 1);
});

test("an empty scan: recall 0, precision n/a, nothing crashes, the report still prints", () => {
  const report = scoreAudit(key, [], []);
  assert.equal(report.recall, 0);
  assert.equal(report.precision, null);
  assert.equal(report.falseAlarms.length, 0);
  const text = formatReport(report);
  assert.match(text, /recall: +0\/15 \(0%\)/);
  assert.match(text, /precision: +n\/a/);
  assert.match(text, /no agent runs/);
});

test("paths are compared without './' and with forward slashes", () => {
  assert.equal(normalizePath(".\\src\\a.ts"), "src/a.ts");
  assert.equal(normalizePath("./src/a.ts"), "src/a.ts");
  const report = scoreAudit(key, [finding("secrets.committed", "./.env", { detector: "rule" })], []);
  assert.equal(report.rows.find((r) => r.ruleId === "secrets.committed")?.result, "found");
});

test("severity: shows ours against expected, and which way it is off", () => {
  const findings = perfect().map((f) => (f.ruleId === "webhook.no_signature" ? { ...f, severity: "medium" } : f));
  const text = formatReport(scoreAudit(key, findings, []));
  assert.match(text, /webhook\.no_signature .*medium → critical \(lower\)/);
});

test("cost: per agent, the total, and the prompt versions and models", () => {
  const report = scoreAudit(key, perfect(), [run("security", 0.0123), run("rls", 0.02), run("performance", 0.0004, { promptVersion: null })]);
  assert.equal(report.costUsd, 0.0327);
  assert.deepEqual(report.promptVersions, ["rls@1", "security@1"]);
  assert.deepEqual(report.models, ["m"]);
  const text = formatReport(report);
  assert.match(text, /total cost: +\$0\.0327/);
  assert.match(text, /security +succeeded +4 /);
});

test("the table prints a row per expected item with a mark", () => {
  const text = formatReport(scoreAudit(key, perfect().slice(0, 3), []));
  assert.equal((text.match(/✓ found/g) ?? []).length, 3);
  assert.equal((text.match(/✗ missed/g) ?? []).length, 12);
});

test("key: a duplicate expected item or id is refused (it would count twice in recall)", () => {
  const item = { id: 1, ruleId: "a.b", path: "x.ts", detector: "rule", severity: "high" };
  assert.throws(() => parseAnswerKey({ expected: [item, { ...item, id: 2 }] }), /duplicate expected item/);
  assert.throws(() => parseAnswerKey({ expected: [item, { ...item, ruleId: "c.d" }] }), /duplicate expected item/);
});

test("area match: a finding that already matches a sibling item exactly is not counted as 'half right' for the others", () => {
  const report = scoreAudit(key, [finding("rls.policy_always_true", "supabase/migrations/20261101000000_init.sql", { area: "rls" })], []);
  assert.equal(report.matched, 1);
  assert.equal(report.areaMatches, 0);
});

test("everything printed from a repository or a model is cleaned: paths, rule ids and agent names too", () => {
  const report = scoreAudit(key, [finding("security.other", "src/\u001b[31mevil.ts")], [run("sec\u001burity", 0.01)]);
  const text = formatReport(report);
  assert.ok(!/[\u0000-\u0009\u000b-\u001f\u007f]/.test(text));
  assert.equal(report.falseAlarms[0]?.path, "src/ [31mevil.ts");
});

test("recall per area: the supabase_config agent's items are counted on their own", () => {
  const onlyConfig = perfect().filter((f) => f.ruleId.startsWith("supabase."));
  const report = scoreAudit(key, onlyConfig, []);
  const byArea = Object.fromEntries(report.areaRecall.map((entry) => [entry.area, `${entry.found}/${entry.total}`]));
  assert.deepEqual(byArea, { security: "0/5", rls: "0/4", performance: "0/2", ai_cost: "0/2", supabase_config: "2/2" });
  assert.match(formatReport(report), /supabase_config: +2\/2 \(100%\)/);
});

test("the planted Supabase settings bugs: a wrong rule id on config.toml is half right, and the clean login code is must-not-flag", () => {
  const half = scoreAudit(key, [finding("supabase.redirect_url_unsafe", "supabase/config.toml", { area: "supabase_config" })], []);
  assert.equal(half.areaMatches, 2); // both expected items on that file are "right file and area"
  assert.equal(half.falseAlarms.length, 1); // redirect_url_unsafe is not in the key for that file
  const login = scoreAudit(key, [finding("supabase.redirect_url_unsafe", "src/app/login/actions.ts", { area: "supabase_config" })], []);
  assert.equal(login.falseAlarms[0]?.reason, "must_not_flag");
  const other = scoreAudit(key, [finding("supabase.other", "supabase/config.toml", { area: "supabase_config" })], []);
  assert.equal(other.falseAlarms.length, 0); // supabase.other on that file is "also acceptable"
});

test("a finding found only live counts like any other: matched, and shown as found by 'live'", () => {
  const report = scoreAudit(key, [finding("rls.disabled", "supabase/migrations/20261101000000_init.sql", { detector: "live", area: "rls" })], []);
  const row = report.rows.find((r) => r.ruleId === "rls.disabled");
  assert.equal(row?.result, "found");
  assert.equal(row?.by, "live");
});

test("a mustNotFlag item with a ruleId forbids only that rule on the file (golden set keys)", () => {
  const narrow = parseAnswerKey({
    expected: [{ id: 1, ruleId: "perf.missing_fk_index", path: "a.sql", detector: "rule", severity: "medium" }],
    mustNotFlag: [{ path: "a.sql", ruleId: "rls.disabled" }],
  });
  const report = scoreAudit(narrow, [finding("perf.missing_fk_index", "a.sql", { detector: "rule" }), finding("rls.disabled", "a.sql")], []);
  assert.equal(report.matched, 1);
  assert.deepEqual(report.falseAlarms.map((alarm) => [alarm.ruleId, alarm.reason]), [["rls.disabled", "must_not_flag"]]);
});
