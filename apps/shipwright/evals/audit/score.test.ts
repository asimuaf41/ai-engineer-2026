import assert from "node:assert/strict";
import { test } from "node:test";
import { loadGoldenSet, parseGoldenKey } from "./golden.ts";
import { MAX_DETAILS, scoreAudit, type ScoredFinding, type Source, type SourceScore } from "./score.ts";

// A small made-up key, so each case is easy to check by hand.
const key = parseGoldenKey({
  expected: [
    { id: 1, ruleId: "rls.disabled", path: "db.sql", detector: "rule", severity: "critical" },
    { id: 2, ruleId: "auth.idor", path: "route.ts", detector: "agent", severity: "high" },
    { id: 3, ruleId: "ai.no_rate_limit", path: "ai.ts", detector: "agent", severity: "high" },
  ],
  alsoAcceptable: [{ ruleId: "security.other", path: "route.ts" }],
  mustNotFlag: [{ path: "good.ts" }, { path: "db.sql", ruleId: "rls.policy_always_true" }],
});

const finding = (ruleId: string, path: string, detector: "rule" | "agent" = "agent"): ScoredFinding => ({ ruleId, path, detector, severity: "medium" });
const perfect = [finding("rls.disabled", "db.sql", "rule"), finding("auth.idor", "route.ts"), finding("ai.no_rate_limit", "ai.ts")];

const entry = (scores: SourceScore[], source: Source) => scores.find((score) => score.source === source)!;
const total = (scores: SourceScore[], field: "tp" | "fp" | "fn" | "decoys_flagged") => scores.reduce((sum, score) => sum + score[field], 0);
const totals = (scores: SourceScore[]) => [total(scores, "tp"), total(scores, "fp"), total(scores, "fn"), total(scores, "decoys_flagged")]; // tp, fp, fn, decoys

test("perfect audit: every item found, no false alarms", () => {
  const scores = scoreAudit(key, perfect);
  assert.deepEqual(scores.map((score) => score.source), ["rules", "security", "rls", "performance", "ai_cost"]);
  assert.deepEqual(totals(scores), [3, 0, 0, 0]);
  assert.deepEqual([entry(scores, "rules").tp, entry(scores, "security").tp, entry(scores, "ai_cost").tp], [1, 1, 1]);
  assert.deepEqual(scores.flatMap((score) => score.details), []);
});

test("one miss counts for the source that should have found it", () => {
  const scores = scoreAudit(key, perfect.slice(0, 2));
  assert.deepEqual(totals(scores), [2, 0, 1, 0]);
  assert.equal(entry(scores, "ai_cost").fn, 1);
  assert.deepEqual(entry(scores, "ai_cost").details, ["Missed: ai.no_rate_limit in ai.ts"]);
});

test("a rule item that only an agent found: the hit is the agent's, and nothing is missed", () => {
  const scores = scoreAudit(key, [finding("rls.disabled", "db.sql"), ...perfect.slice(1)]);
  assert.equal(entry(scores, "rls").tp, 1);
  assert.equal(entry(scores, "rules").tp + entry(scores, "rules").fn, 0);
});

test("a decoy hit is a false alarm and a flagged decoy", () => {
  const scores = scoreAudit(key, [...perfect, finding("security.other", "./good.ts")]);
  assert.deepEqual(totals(scores), [3, 1, 0, 1]);
  assert.equal(entry(scores, "security").decoys_flagged, 1);
  assert.match(entry(scores, "security").details[0]!, /^Decoy flagged: security\.other in good\.ts/);
});

test("a rule-specific decoy: that rule is a decoy, another rule on the same file is a plain false alarm", () => {
  assert.deepEqual(totals(scoreAudit(key, [...perfect, finding("rls.policy_always_true", "db.sql", "rule")])), [3, 1, 0, 1]);
  const other = scoreAudit(key, [...perfect, finding("rls.privilege_escalation", "db.sql")]);
  assert.deepEqual(totals(other), [3, 1, 0, 0]);
  assert.deepEqual(entry(other, "rls").details, ["False alarm: rls.privilege_escalation in db.sql"]);
});

test("alsoAcceptable is ignored: neither a hit nor a false alarm", () => {
  assert.deepEqual(scoreAudit(key, [...perfect, finding("security.other", "route.ts")]), scoreAudit(key, perfect));
});

test("a rule finding and an agent finding for the same rule and file count once, as the rule's", () => {
  for (const pair of [[finding("rls.disabled", "db.sql", "rule"), finding("rls.disabled", "db.sql")], [finding("rls.disabled", "db.sql"), finding("rls.disabled", "db.sql", "rule")]]) {
    const scores = scoreAudit(key, pair);
    assert.equal(entry(scores, "rules").tp, 1);
    assert.equal(entry(scores, "rls").tp + entry(scores, "rls").fp, 0);
  }
});

test("a sign-in settings false alarm counts under security", () => {
  const scores = scoreAudit(key, [...perfect, finding("supabase.redirect_url_unsafe", "good.ts")]);
  assert.deepEqual([entry(scores, "security").fp, entry(scores, "security").decoys_flagged], [1, 1]);
});

test("a rule id that is not in the catalog is refused", () => {
  assert.throws(() => scoreAudit(key, [finding("made.up", "a.ts")]), /Unknown rule id/);
});

test("details stop at 30 lines and say how many were left out", () => {
  const many = Array.from({ length: 45 }, (_, i) => finding("security.other", `file-${i}.ts`));
  const security = entry(scoreAudit(key, many), "security");
  assert.equal(security.fp, 45);
  assert.equal(security.details.length, MAX_DETAILS);
  assert.equal(security.details.at(-1), "...and 17 more"); // 45 false alarms + 1 miss = 46 lines, 29 are shown
});

test("a key that can't be scored is refused", () => {
  const item = { id: 1, ruleId: "rls.disabled", path: "a.sql", detector: "rule", severity: "high" };
  assert.throws(() => parseGoldenKey({ expected: [item], mustNotFlag: [{ path: "a.sql" }] }), /both allowed and in mustNotFlag/);
  assert.throws(() => parseGoldenKey({ expected: [item, { ...item, id: 2 }] }), /duplicate expected item/);
  assert.throws(() => parseGoldenKey({ expected: [{ ...item, ruleId: "rls.nope" }] }), /unknown rule id/);
  assert.throws(() => parseGoldenKey({ expected: [{ ...item, ruleId: "supabase.other" }] }), /can't be scored/);
  assert.throws(() => parseGoldenKey({ expected: [item], mustNotFlag: [{ path: "b.ts", ruleid: "rls.other" }] }), /not valid at mustNotFlag/);
  assert.throws(() => parseGoldenKey({ expected: [item], mustNotFLag: [{ path: "b.ts" }] }), /mustNotFLag/);
});

test("the real golden set loads: version g2, 3 repos, 13 + 1 + 8 items", () => {
  const set = loadGoldenSet();
  assert.equal(set.version, "g2");
  assert.deepEqual(set.repos.map((repo) => [repo.repo, repo.github, repo.key.expected.length]), [
    ["vibe-notes", "asimuaf41/vibe-notes-demo", 13],
    ["clean-crm", "asimuaf41/clean-crm-demo", 1],
    ["promptly", "asimuaf41/promptly-demo", 8],
  ]);
});

test("promptly with no findings: everything is missed (rules 3, security 2, ai_cost 3)", () => {
  const promptly = loadGoldenSet().repos.find((repo) => repo.repo === "promptly")!;
  const scores = scoreAudit(promptly.key, []);
  console.log(`\npromptly, no findings:\n${scores.map((s) => `  ${s.source.padEnd(12)} tp ${s.tp}  fp ${s.fp}  fn ${s.fn}  decoys ${s.decoys_flagged}`).join("\n")}\n`);
  assert.deepEqual(scores.map((score) => score.fn), [3, 2, 0, 0, 3]);
});
