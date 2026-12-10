import assert from "node:assert/strict";
import test from "node:test";
import { TEMPLATE_GAVE_UP } from "./plan.ts";
import { canDiscard, canRetryFix, needsPrRefresh, retriesWithAI, checkChips, riskReason, safePrUrl } from "./view-model.ts";

test("the chips say what each check found", () => {
  assert.deepEqual(checkChips({ applies: true, parses: true, ruleRerun: "gone" }).map((chip) => chip.label), ["Applies cleanly", "Code still parses", "Problem gone"]);
  assert.deepEqual(checkChips({ applies: true, parses: true, ruleRerun: "n/a" })[2], { label: "Checked by a human only", tone: "neutral" });
  assert.equal(checkChips({ applies: false, parses: false, ruleRerun: "still_there" }).every((chip) => chip.tone === "bad"), true);
});

test("only an admin can discard, and only before GitHub has it", () => {
  for (const status of ["awaiting_approval", "approved", "failed", "stale"] as const) assert.equal(canDiscard(status, true), true, status);
  for (const status of ["generating", "opened", "merged", "closed", "discarded"] as const) assert.equal(canDiscard(status, true), false, status);
  assert.equal(canDiscard("awaiting_approval", false), false);
});

test("try again: a dead fix, an admin, an open finding and a rule a pull request can solve", () => {
  const ok = { status: "failed", canManage: true, findingStatus: "open", ruleId: "rls.disabled", method: "template", error: "This took too long. Please try again." } as const;
  assert.equal(canRetryFix(ok), true);
  assert.equal(canRetryFix({ ...ok, status: "stale", findingStatus: "proven" }), true);
  assert.equal(canRetryFix({ ...ok, canManage: false }), false);
  assert.equal(canRetryFix({ ...ok, status: "discarded" }), false);
  assert.equal(canRetryFix({ ...ok, findingStatus: "fixed" }), false);
  assert.equal(canRetryFix({ ...ok, ruleId: "webhook.no_signature", method: "agent" }), true);
  for (const ruleId of ["secrets.committed", "ai.no_rate_limit"]) assert.equal(canRetryFix({ ...ok, ruleId }), false, ruleId);
});

test("a template that gave up offers the AI, any other failure tries the template again", () => {
  const ok = { status: "failed", canManage: true, findingStatus: "open", ruleId: "rls.disabled", method: "template", error: TEMPLATE_GAVE_UP } as const;
  assert.equal(retriesWithAI(ok), true);
  assert.equal(retriesWithAI({ ...ok, error: "We couldn't read your code. Try again." }), false);
  assert.equal(retriesWithAI({ ...ok, canManage: false }), false);
  assert.equal(retriesWithAI({ ...ok, method: "agent" }), false); // already the AI: the button says "Try again"
});

test("the risk sentence loses its level word", () => {
  assert.equal(riskReason("Medium: screens that show other people will be empty."), "Screens that show other people will be empty.");
  assert.equal(riskReason("Nothing changes for your users."), "Nothing changes for your users.");
});

test("only a real GitHub pull request address becomes a link", () => {
  assert.equal(safePrUrl("https://github.com/o/r/pull/12"), "https://github.com/o/r/pull/12");
  for (const url of ["javascript:alert(1)", "http://github.com/o/r/pull/1", "https://github.com.evil.example/o/r/pull/1", "https://github.com/o/r/issues/1", null]) {
    assert.equal(safePrUrl(url), null, String(url));
  }
});

test("only an open pull request that was not checked for 2 minutes is asked about again", () => {
  const now = Date.parse("2026-12-09T10:00:00Z");
  assert.equal(needsPrRefresh("opened", "2026-12-09T09:57:00Z", now), true);
  assert.equal(needsPrRefresh("opened", null, now), true);
  assert.equal(needsPrRefresh("opened", "2026-12-09T09:59:00Z", now), false);
  for (const status of ["approved", "merged", "closed"] as const) assert.equal(needsPrRefresh(status, null, now), false, status);
});
