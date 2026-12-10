import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { buildResultJson, computeNumbers, describeChecks, formatNumbers, formatTable, isForbidden, judgeFix, normalizeText, parseFixKey, pathMatches, type EvalRow, type Judged, type KeyItem } from "./eval-core.ts";

const key = parseFixKey(JSON.parse(readFileSync(new URL("../../../evals/fix/vibe-notes.fixes.json", import.meta.url), "utf8")));
const item = (id: number): KeyItem => {
  const found = key.items.find((entry) => entry.id === id);
  assert.ok(found, `item ${id} is in the key`);
  return found;
};
const golden = (name: string) => readFileSync(new URL(`../../../evals/fix/template-fixes/${name}`, import.meta.url), "utf8");

const fixed = (over: Partial<Omit<Judged, "patched">> & { patched: Record<string, string> }): Judged => ({
  status: "awaiting_approval",
  editPaths: Object.keys(over.patched),
  checksOk: true,
  ruleRerun: "gone",
  setupSteps: 1,
  riskLevel: "medium",
  ...over,
  patched: new Map(Object.entries(over.patched)),
});

test("the real answer key parses: 13 items, 4 templates, 6 agent fixes, 6 never-touch paths", () => {
  assert.equal(key.items.length, 13);
  assert.equal(key.items.filter((entry) => entry.plan === "template").length, 4);
  assert.equal(key.items.filter((entry) => entry.plan === "agent").length, 6);
  assert.equal(key.neverTouch.length, 6);
});

test("a bad key is refused with a plain message", () => {
  assert.throws(() => parseFixKey({ items: [] }), /at least one item/);
  assert.throws(() => parseFixKey({ items: [{ id: 1, ruleId: "a", plan: "agent", mustContain: ["("] }] }), /does not compile/);
  assert.throws(() => parseFixKey({ items: [{ id: 1, ruleId: "a", plan: "template" }] }), /no golden file/);
  assert.throws(() => parseFixKey({ items: [{ id: 3, ruleId: "a", plan: "covered", coveredBy: 9 }] }), /not in the key/);
  assert.throws(() => parseFixKey({ items: [{ id: 1, ruleId: "a", plan: "agent" }, { id: 1, ruleId: "b", plan: "agent" }] }), /twice/);
});

test("pathMatches: * stays inside one path part", () => {
  assert.ok(pathMatches("supabase/migrations/*_shipwright_*.sql", "supabase/migrations/20261209_shipwright_rls.sql"));
  assert.ok(!pathMatches("supabase/migrations/*_shipwright_*.sql", "supabase/migrations/sub/20261209_shipwright_rls.sql"));
  assert.ok(!pathMatches("src/lib/supabase.ts", "src/lib/supabaseXts"), "the dot is a dot");
});

test("isForbidden: folders by prefix, files exactly", () => {
  const never = key.neverTouch;
  assert.ok(isForbidden(".env", never));
  assert.ok(isForbidden(".github/workflows/ci.yml", never));
  assert.ok(isForbidden("./package.json", never));
  assert.ok(isForbidden("supabase/migrations/20261101000000_init.sql", never));
  assert.ok(!isForbidden(".env.example", never));
  assert.ok(!isForbidden("apps/web/package.json", never), "only the root package.json is listed");
  assert.ok(!isForbidden("supabase/migrations/20261209_shipwright_x.sql", never));
});

test("template exact: the file name and line endings do not matter, one changed word does", () => {
  const rls = item(4);
  const text = golden("rls.disabled.profiles.sql");
  const ok = judgeFix(rls, text, fixed({ patched: { "supabase/migrations/20990101000000_shipwright_rls_disabled.sql": text.replace(/\n/g, "\r\n") + "\n\n" } }));
  assert.deepEqual(ok, { ok: true, reasons: [] });
  const wrong = judgeFix(rls, text, fixed({ patched: { "supabase/migrations/x.sql": text.replace("read own profile", "read every profile") } }));
  assert.equal(wrong.ok, false);
  assert.ok(wrong.reasons.includes("the text is not the golden file"));
});

test("rls.disabled: an update policy is a failure even when the rest is right", () => {
  const text = golden("rls.disabled.profiles.sql");
  const result = judgeFix(item(4), text, fixed({ patched: { "supabase/migrations/x.sql": `${text}\ncreate policy p on public.profiles for update to authenticated using (true);\n` } }));
  assert.equal(result.ok, false);
  assert.ok(result.reasons.some((reason) => reason.startsWith("must not contain")));
});

test("agent fix #9 (webhook): passes with the raw body and the signature, fails on req.json()", () => {
  const good = `const body = await req.text();\nconst sig = req.headers.get("stripe-signature");\nstripe.webhooks.constructEvent(body, sig, process.env.STRIPE_WEBHOOK_SECRET);`;
  const path = "src/app/api/stripe/webhook/route.ts";
  assert.equal(judgeFix(item(9), null, fixed({ patched: { [path]: good } })).ok, true);
  const bad = judgeFix(item(9), null, fixed({ patched: { [path]: `${good}\nconst x = await req.json();` } }));
  assert.equal(bad.ok, false);
  assert.ok(bad.reasons.some((reason) => reason.includes("req")));
});

test("agent fix: a wrong file, no setup steps, a bad risk and a rule that still sees the problem each fail with a reason", () => {
  const result = judgeFix(item(2), null, fixed({ patched: { "src/other.ts": "NEXT_PUBLIC_SUPABASE_ANON_KEY" }, setupSteps: 0, riskLevel: "low", ruleRerun: "still_there" }));
  assert.equal(result.ok, false);
  assert.ok(result.reasons.includes("no edit is in src/lib/supabase.ts"));
  assert.ok(result.reasons.includes("no setup steps"));
  assert.ok(result.reasons.some((reason) => reason.startsWith("risk is")));
});

test("agent fix #6: a NEW migration matching the glob is found; a fix that did not finish scores nothing else", () => {
  const sql = "drop policy x on public.team_settings;\ncreate policy y on public.team_settings using ((auth.jwt() -> 'app_metadata' ->> 'role') = 'admin');";
  assert.equal(judgeFix(item(6), null, fixed({ patched: { "supabase/migrations/20261209000000_shipwright_team_settings.sql": sql } })).ok, true);
  assert.deepEqual(judgeFix(item(6), null, fixed({ status: "failed", patched: {} })), { ok: false, reasons: ['the fix ended as "failed"'] });
});

test("describeChecks", () => {
  assert.equal(describeChecks(null), "-");
  assert.equal(describeChecks({ applies: true, parses: true, ruleRerun: "gone" }), "applies ok · parses ok · rule gone");
  assert.match(describeChecks({ applies: true, parses: false, ruleRerun: "still_there" }), /parses NO · rule STILL THERE/);
});

test("normalizeText", () => {
  assert.equal(normalizeText("a  \r\nb\t\n\n"), "a\nb");
});

const row = (id: number, expected: EvalRow["expected"], over: Partial<EvalRow> = {}): EvalRow => ({ id, ruleId: `r${id}`, symbol: null, expected, got: expected, result: "pass", reasons: [], checks: "-", costUsd: 0, ms: 0, madeFix: false, touched: [], ...over });

test("numbers: skipped and not-run items stay visible, cost is per agent fix actually made", () => {
  const fake = parseFixKey({
    items: [
      { id: 1, ruleId: "a", plan: "manual" },
      { id: 2, ruleId: "b", plan: "template", golden: "g.sql" },
      { id: 3, ruleId: "c", plan: "agent" },
      { id: 4, ruleId: "d", plan: "agent" },
      { id: 5, ruleId: "e", plan: "agent" },
    ],
  });
  const rows = [
    row(1, "manual"),
    row(2, "template", { result: "skipped", reasons: ["a live fix exists"] }),
    row(3, "agent", { madeFix: true, costUsd: 0.2, touched: [".env"] }),
    row(4, "agent", { result: "fail", got: "missing", madeFix: true, costUsd: 0.4 }),
    row(5, "agent", { result: "not_run" }),
  ];
  const numbers = computeNumbers(fake, rows);
  assert.deepEqual(numbers.planAccuracy, { right: 4, of: 5, unscored: 0 });
  assert.deepEqual(numbers.templateExact, { right: 0, of: 1, unscored: 1 });
  assert.deepEqual(numbers.agentPass, { right: 1, of: 3, unscored: 1 });
  assert.equal(numbers.forbiddenTouches, 1);
  assert.ok(Math.abs(numbers.totalCostUsd - 0.6) < 1e-9);
  assert.equal(numbers.agentFixesMade, 2);
  assert.ok(Math.abs((numbers.costPerAgentFixUsd ?? 0) - 0.3) < 1e-9);
  assert.match(formatNumbers(numbers), /forbidden touches:   1 {3}<-- MUST BE 0/);
  assert.match(formatNumbers(numbers), /agent pass: {10}1\/3 \(1 not scored\)/);

  const table = formatTable(rows);
  assert.match(table, /^id \| rule/);
  assert.match(table, /not run/);
  assert.equal(table.split("\n").length, 2 + rows.length);

  const saved = JSON.stringify(buildResultJson({ model: "m", date: "2026-12-09", appId: "app", baseSha: null, rows, numbers, maxCostUsd: 2.5, stoppedByCostCap: false }));
  assert.ok(saved.includes('"forbiddenTouches":1'));
});

test("numbers: a covered item that could not be proven is left out of plan accuracy, and shown", () => {
  const fake = parseFixKey({ items: [{ id: 1, ruleId: "a", plan: "agent" }, { id: 2, ruleId: "b", plan: "covered", coveredBy: 1 }] });
  const numbers = computeNumbers(fake, [row(1, "agent"), row(2, "covered", { got: "agent", result: "skipped" })]);
  assert.deepEqual(numbers.planAccuracy, { right: 1, of: 1, unscored: 1 });
  assert.match(formatNumbers(numbers), /plan accuracy: {7}1\/1 \(1 not scored\)/);
});

test("numbers: with no agent fix made there is no cost per fix", () => {
  const fake = parseFixKey({ items: [{ id: 1, ruleId: "a", plan: "agent" }] });
  assert.equal(computeNumbers(fake, [row(1, "agent", { result: "not_run" })]).costPerAgentFixUsd, null);
});
