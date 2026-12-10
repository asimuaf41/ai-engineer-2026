import assert from "node:assert/strict";
import { test } from "node:test";
import { canStartFix, isLiveFix, planFor, SECRET_STEPS, sharesOnePatch, STUCK_AFTER_MS, patchCovers } from "./plan.ts";

test("plan: the table from the brief", () => {
  for (const rule of ["rls.disabled", "rls.policy_always_true", "rls.definer_no_search_path", "perf.missing_fk_index"]) assert.equal(planFor(rule), "template", rule);
  assert.equal(planFor("secrets.committed"), "manual");
  assert.equal(planFor("ai.no_rate_limit"), "expert");
  assert.equal(planFor("rls.privilege_escalation"), "expert");
  assert.equal(planFor("webhook.no_signature"), "agent");
  assert.equal(planFor("something.new"), "agent");
  assert.equal(SECRET_STEPS.length, 3);
});

test("plan: only open and proven findings can start a fix", () => {
  assert.deepEqual(["open", "proven", "fixing", "fixed", "dismissed"].map(canStartFix), [true, true, false, false, false]);
});

test("plan: only the index fix is one patch for every finding of its rule", () => {
  assert.equal(sharesOnePatch("perf.missing_fk_index"), true);
  assert.equal(sharesOnePatch("rls.disabled"), false);
});

test("plan: a live fix is shown; a dead or finished one never blocks a new one", () => {
  const now = Date.parse("2026-12-07T12:00:00Z");
  const at = (msAgo: number) => new Date(now - msAgo).toISOString();
  assert.equal(isLiveFix({ status: "generating", createdAt: at(1000) }, now), true);
  assert.equal(isLiveFix({ status: "generating", createdAt: at(STUCK_AFTER_MS + 1000) }, now), false);
  for (const status of ["awaiting_approval", "approved", "opened"]) assert.equal(isLiveFix({ status, createdAt: at(STUCK_AFTER_MS * 100) }, now), true, status);
  for (const status of ["failed", "stale", "discarded", "merged", "closed"]) assert.equal(isLiveFix({ status, createdAt: at(1000) }, now), false, status);
});

test("a shared index patch covers only the columns it really indexes", () => {
  const diff = "+create index if not exists notes_author_id_idx on public.notes (author_id);\n";
  assert.equal(patchCovers("notes.author_id", diff), true);
  assert.equal(patchCovers("notes.team_id", diff), false);
  assert.equal(patchCovers("other.author_id", diff), false);
  assert.equal(patchCovers("notes.author_id", null), true); // still being made: do not start a second one
  assert.equal(patchCovers(null, diff), false);
});
