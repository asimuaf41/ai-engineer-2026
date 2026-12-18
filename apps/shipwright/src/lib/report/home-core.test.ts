import assert from "node:assert/strict";
import { test } from "node:test";
import { areaCounts, ctaFor, deltaWords, filterByArea, homeState, layoutAnimates, proofState, scoreAlt, scoreDelta, shouldCountUp, sinceTiles, whyNot100 } from "./home-core.ts";

const open = (id: string, points: number, area: "security" | "rls" | "performance" | "ai_cost" = "security") => ({ id, title: `T ${id}`, points, area, isNew: false });

test("an unknown score is never turned into 0 or into a delta", () => {
  assert.equal(scoreDelta({ now: null, previous: null, first: null }), null);
  assert.equal(scoreDelta({ now: 80, previous: null, first: 80 }), null);
  assert.equal(deltaWords(null), "First audit");
  assert.equal(scoreAlt({ now: null, previous: null, first: null }, "Not checked yet"), "Production score: not checked yet.");
});

test("delta and its words", () => {
  assert.equal(scoreDelta({ now: 80, previous: 57, first: 57 }), 23);
  assert.equal(deltaWords(23), "Up 23 since last audit");
  assert.equal(deltaWords(-4), "Down 4 since last audit");
  assert.equal(deltaWords(0), "No change since last audit");
  assert.equal(scoreAlt({ now: 80, previous: 57, first: 57 }, "Needs work"), "Production score 80 out of 100, needs work, up 23 since last audit.");
});

test("the state of the page", () => {
  const none = { now: null, previous: null, first: null };
  const active = { id: "a", status: "running" as const, progress: 10, startedAt: "x" };
  assert.equal(homeState({ score: none, activeAudit: null, openTotal: 0 }), "never_audited");
  assert.equal(homeState({ score: none, activeAudit: active, openTotal: 0 }), "first_running");
  assert.equal(homeState({ score: { now: 80, previous: null, first: 80 }, activeAudit: active, openTotal: 3 }), "re_running");
  assert.equal(homeState({ score: { now: 100, previous: 90, first: 50 }, activeAudit: null, openTotal: 0 }), "all_good");
  assert.equal(homeState({ score: { now: 80, previous: null, first: 80 }, activeAudit: null, openTotal: 3 }), "problems");
});

test("why not 100: top 3, the rest summed, points add up to the gap", () => {
  const report = { score: { now: 80, previous: null, first: null }, open: [open("a", 2), open("b", 12), open("c", 4), open("d", 1), open("e", 1)] };
  const why = whyNot100(report as never);
  assert.ok(why);
  assert.deepEqual(why.rows.map((row) => row.id), ["b", "c", "a"]);
  assert.equal(why.moreCount, 2);
  assert.equal(why.morePoints, 2);
  assert.equal(why.otherPoints, 0);
  assert.equal(why.rows.reduce((t, r) => t + r.points, 0) + why.morePoints, why.gap);
});

test("why not 100: points we cannot list are said, not hidden; a perfect or unknown score has no list", () => {
  const cut = whyNot100({ score: { now: 70, previous: null, first: null }, open: [open("a", 12)] } as never);
  assert.equal(cut?.otherPoints, 18);
  assert.equal(whyNot100({ score: { now: 100, previous: null, first: null }, open: [] } as never), null);
  assert.equal(whyNot100({ score: { now: null, previous: null, first: null }, open: [] } as never), null);
});

test("proof names: inconclusive is shown as couldn't check", () => {
  assert.equal(proofState("inconclusive"), "couldnt_check");
  assert.equal(proofState("proven"), "proven");
  assert.equal(proofState("code_only"), "code_only");
});

test("tiles come from the audit summary, with a fallback", () => {
  const base = { open: [{ isNew: true }, { isNew: false }], openTotal: 2, fixed: [{}, {}, {}] };
  assert.deepEqual(sinceTiles({ ...base, lastAudit: null } as never), { newCount: 1, fixedCount: 3, openCount: 2 });
  assert.deepEqual(sinceTiles({ ...base, lastAudit: { summary: { new: 5, fixed: 4 } } } as never), { newCount: 5, fixedCount: 4, openCount: 2 });
});

test("filter and counts", () => {
  const list = [open("a", 1, "security"), open("b", 1, "rls"), open("c", 1, "security")];
  assert.deepEqual(areaCounts(list), { security: 2, rls: 1, performance: 0, ai_cost: 0 });
  assert.equal(filterByArea(list, "security").length, 2);
  assert.equal(filterByArea(list, "performance").length, 0);
  assert.equal(filterByArea(list, null).length, 3);
});

test("one button per card", () => {
  const fix = { id: "f1", status: "pr_open", prUrl: "https://github.com/a/b/pull/7", prNumber: 7 };
  assert.deepEqual(ctaFor({ status: "fixing", fix }, true), { kind: "pr", label: "PR #7 in review", href: "https://github.com/a/b/pull/7" });
  assert.equal(ctaFor({ status: "fixing", fix: { ...fix, prUrl: null, prNumber: null } }, false).kind, "fix_page");
  assert.equal(ctaFor({ status: "proven", fix: null }, true).kind, "fix");
  assert.equal(ctaFor({ status: "proven", fix: null }, false).kind, "details");
  assert.equal(ctaFor({ status: "open", fix: null }, true).kind, "details");
});

test("count up only for a score the founder has not seen", () => {
  const base = { lastAuditId: "s2", seenAuditId: "s1", now: 80, previous: 74, reducedMotion: false };
  assert.equal(shouldCountUp(base), true);
  assert.equal(shouldCountUp({ ...base, seenAuditId: "s2" }), false);
  assert.equal(shouldCountUp({ ...base, reducedMotion: true }), false);
  assert.equal(shouldCountUp({ ...base, previous: null }), false);
  assert.equal(shouldCountUp({ ...base, previous: 80 }), false);
  assert.equal(shouldCountUp({ ...base, now: null }), false);
});

test("layout animation only with few cards and never with reduced motion", () => {
  assert.equal(layoutAnimates(24, false), true);
  assert.equal(layoutAnimates(25, false), false);
  assert.equal(layoutAnimates(3, true), false);
});
