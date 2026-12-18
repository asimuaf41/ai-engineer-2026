import assert from "node:assert/strict";
import { test } from "node:test";
import { cleanTrend, confirmedOn, fixedProof, formatDay, prLabel, safeHref, trendSummary } from "./progress-core.ts";

const point = (score: number, at: string) => ({ scanId: `s-${at}`, score, at });

// The same story as DEMO_REPORT (kept inline: node --test cannot load the shared package's extensionless imports).
const DEMO_TREND = [
  point(57, "2026-11-23T10:00:00.000Z"),
  point(61, "2026-11-27T10:00:00.000Z"),
  point(66, "2026-12-01T10:00:00.000Z"),
  point(70, "2026-12-05T10:00:00.000Z"),
  point(74, "2026-12-09T10:00:00.000Z"),
  point(80, "2026-12-14T09:30:00.000Z"),
];
const PROFILES = {
  before: { checkId: "rls-count-rows", summary: "A stranger could count 1,240 rows in profiles", at: "2026-11-23T10:00:00.000Z" },
  after: { checkId: "rls-count-rows", result: "not_reproduced", summary: "A stranger sees 0 rows in profiles", at: "2026-12-09T10:00:00.000Z" },
};
const ORDERS_INDEX = { before: null, after: null };

test("a trend needs two audits; one or none says nothing", () => {
  assert.equal(trendSummary([]), null);
  assert.equal(trendSummary([point(80, "2026-12-14T09:30:00.000Z")]), null);
});

test("the demo story: 57 to 80 over 3 weeks, from the audits' own dates", () => {
  assert.deepEqual(trendSummary(DEMO_TREND), { from: 57, to: 80, spanWords: "3 weeks" });
});

test("the span is in days under 2 weeks, and 'today' for the same day", () => {
  assert.equal(trendSummary([point(50, "2026-12-01T10:00:00.000Z"), point(60, "2026-12-02T10:00:00.000Z")])?.spanWords, "1 day");
  assert.equal(trendSummary([point(50, "2026-12-01T10:00:00.000Z"), point(60, "2026-12-09T10:00:00.000Z")])?.spanWords, "8 days");
  assert.equal(trendSummary([point(50, "2026-12-01T10:00:00.000Z"), point(60, "2026-12-01T18:00:00.000Z")])?.spanWords, "today");
  assert.equal(trendSummary([point(50, "2026-12-01T10:00:00.000Z"), point(60, "2026-12-08T10:00:00.000Z")])?.spanWords, "7 days");
  assert.equal(trendSummary([point(50, "2026-12-01T10:00:00.000Z"), point(60, "2026-12-15T10:00:00.000Z")])?.spanWords, "2 weeks");
});

test("a score that went DOWN is still reported as it is", () => {
  assert.deepEqual(trendSummary([point(80, "2026-12-01T10:00:00.000Z"), point(60, "2026-12-15T10:00:00.000Z")]), { from: 80, to: 60, spanWords: "2 weeks" });
});

test("live proof needs both the before and the after in words; half a story is 'fixed in code'", () => {
  assert.equal(fixedProof(PROFILES), "live");
  assert.equal(fixedProof(ORDERS_INDEX), "code_only");
  assert.equal(fixedProof({ before: PROFILES.before, after: null }), "code_only");
  assert.equal(fixedProof({ before: { checkId: null, summary: null, at: null }, after: PROFILES.after }), "code_only");
});

test("an inconclusive re-check is not a confirmed 'After'", () => {
  assert.ok(PROFILES.after);
  assert.equal(fixedProof({ before: PROFILES.before, after: { ...PROFILES.after, result: "inconclusive" } }), "code_only");
});

test("'confirmed on' uses the audit's date, then the fix date, and never invents one", () => {
  assert.equal(confirmedOn({ after: { checkId: null, result: null, summary: null, at: "2026-12-09T10:00:00.000Z" }, fixedAt: "2026-12-05T10:00:00.000Z" }), "9 Dec 2026");
  assert.equal(confirmedOn({ after: null, fixedAt: "2026-12-05T10:00:00.000Z" }), "5 Dec 2026");
  assert.equal(confirmedOn({ after: null, fixedAt: null }), null);
  assert.equal(confirmedOn({ after: null, fixedAt: "not a date" }), null);
});

test("a day prints in UTC, so the server and the browser agree", () => {
  assert.equal(formatDay("2026-12-14T23:30:00.000Z"), "14 Dec 2026");
  assert.equal(formatDay("garbage"), "");
});

test("only a real https address becomes a link", () => {
  assert.equal(safeHref("https://github.com/acme/app/pull/12"), "https://github.com/acme/app/pull/12");
  assert.equal(safeHref("javascript:alert(1)"), null);
  assert.equal(safeHref("http://github.com/acme/app/pull/12"), null);
  assert.equal(safeHref("data:text/html,hi"), null);
  assert.equal(safeHref("/relative/path"), null);
  assert.equal(safeHref(""), null);
});

test("the PR label has a number when we know it", () => {
  assert.equal(prLabel(7), "PR #7");
  assert.equal(prLabel(null), "Pull request");
});

test("a trend in the wrong order is sorted, and an audit with an unreadable date is left out", () => {
  const messy = [point(80, "2026-12-14T09:30:00.000Z"), point(70, "not a date"), point(57, "2026-11-23T10:00:00.000Z")];
  assert.deepEqual(cleanTrend(messy).map((item) => item.score), [57, 80]);
  assert.deepEqual(trendSummary(messy), { from: 57, to: 80, spanWords: "3 weeks" });
});

test("if the dates are unreadable there is no trend, instead of a made-up one", () => {
  assert.equal(trendSummary([point(57, "x"), point(80, "y")]), null);
  assert.equal(trendSummary([point(57, "2026-11-23T10:00:00.000Z"), point(80, "y")]), null);
});

test("the span near the 2-week line: 13 days is days, 14 is weeks", () => {
  assert.equal(trendSummary([point(50, "2026-12-01T10:00:00.000Z"), point(60, "2026-12-14T10:00:00.000Z")])?.spanWords, "13 days");
  assert.equal(trendSummary([point(50, "2026-12-01T10:00:00.000Z"), point(60, "2026-12-15T10:00:00.000Z")])?.spanWords, "2 weeks");
});

test("a link that carries a login is not a link", () => {
  assert.equal(safeHref("https://user:pw@evil.example/pull/1"), null);
  assert.equal(safeHref("https://user@evil.example/pull/1"), null);
});
