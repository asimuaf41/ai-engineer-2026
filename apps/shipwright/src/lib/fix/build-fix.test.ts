import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runRules } from "../audit/rules/index.ts";
import { migrations } from "../audit/rules/test-inputs.ts";
import { buildFix } from "./build-fix.ts";
import { TEMPLATE_GAVE_UP } from "./plan.ts";

const INIT = readFileSync(new URL("../../../evals/audit/golden/fixtures/vibe-notes/supabase/migrations/20261101000000_init.sql.txt", import.meta.url), "utf8");
const inputs = migrations({ "20261101000000_init.sql": INIT });
const SHA = "a".repeat(40);
const profiles = runRules(inputs).find((finding) => finding.rule_id === "rls.disabled" && finding.symbol === "profiles");

const base = (over: Partial<Parameters<typeof buildFix>[0]> = {}): Parameters<typeof buildFix>[0] => ({
  finding: { ruleId: "rls.disabled", symbol: "profiles", path: profiles?.file_path ?? null, fingerprint: profiles?.fingerprint ?? "" },
  migrations: inputs,
  knownEnvVars: new Set(),
  existingPaths: new Set(["supabase/migrations/20261101000000_init.sql"]),
  baseSha: SHA,
  now: new Date("2026-12-06T10:00:00Z"),
  readOriginals: async () => {
    throw new Error("a template that only adds a file must not read anything");
  },
  ...over,
});

test("buildFix: rls.disabled on profiles makes a reviewed-ready draft", async () => {
  const result = await buildFix(base());
  assert.ok(result.ok);
  if (!result.ok) return;
  const { draft } = result;
  assert.equal(draft.baseSha, SHA);
  assert.equal(draft.filesChanged, 1);
  assert.equal(draft.edits[0]?.path, "supabase/migrations/20261206100000_shipwright_rls_disabled_profiles.sql");
  assert.match(draft.diff, /--- \/dev\/null/);
  assert.match(draft.diff, /\+alter table public\.profiles enable row level security;/);
  assert.doesNotMatch(draft.diff, /20261101000000_init/, "the old migration is not touched");
  assert.deepEqual(draft.checks, { applies: true, parses: true, ruleRerun: "gone", flags: [] });
  assert.equal(draft.risk, "medium");
  assert.ok(draft.note.undoSql?.includes("disable row level security"));
  assert.ok(draft.linesAdded > 0 && draft.linesRemoved === 0 && draft.linesAdded <= 150);
});

test("buildFix: a rule with no template stops with a plain message", async () => {
  const result = await buildFix(base({ finding: { ruleId: "secrets.public_prefix", symbol: null, path: "src/lib/supabase.ts", fingerprint: "x" } }));
  assert.deepEqual(result, { ok: false, message: "We don't have a recipe for this one. Ask an expert." });
});

test("buildFix: a template that cannot apply says so (no owner column)", async () => {
  const source = migrations({ "20261101000000_init.sql": "create table public.events (id bigint primary key, name text);" });
  const found = runRules(source).find((finding) => finding.rule_id === "rls.disabled");
  const result = await buildFix(base({ migrations: source, finding: { ruleId: "rls.disabled", symbol: "events", path: found?.file_path ?? null, fingerprint: found?.fingerprint ?? "" } }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.equal(result.message, TEMPLATE_GAVE_UP); // the message that opens the AI button
});

test("buildFix: the new migration is always newer than the newest one, even when the clock is behind", async () => {
  const result = await buildFix(base({ now: new Date("2020-01-01T00:00:00Z") }));
  assert.ok(result.ok);
  if (result.ok) assert.equal(result.draft.edits[0]?.path, "supabase/migrations/20261101000001_shipwright_rls_disabled_profiles.sql");
});

test("buildFix: a new file may never overwrite a file that exists at the commit", async () => {
  const result = await buildFix(base({ existingPaths: new Set(["supabase/migrations/20261206100000_shipwright_rls_disabled_profiles.sql"]) }));
  assert.equal(result.ok, false);
  if (!result.ok) assert.match(result.message, /already exists/);
});
