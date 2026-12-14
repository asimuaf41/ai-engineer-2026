import assert from "node:assert/strict";
import { test } from "node:test";
import { STUCK_AFTER_MS, canRunAgain, isStopped } from "./stale.ts";

const now = new Date("2026-12-01T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();

test("stale: the clock is 20 minutes, the same as the database", () => {
  assert.equal(STUCK_AFTER_MS, 20 * 60 * 1000);
});

test("stale: a running audit that moved a minute ago is still going, and so is one that is 10 minutes into retries", () => {
  assert.equal(isStopped("running", ago(60_000), now), false);
  assert.equal(isStopped("running", ago(10 * 60_000), now), false);
});

test("stale: quiet for more than 20 minutes means lost, queued too", () => {
  assert.equal(isStopped("running", ago(STUCK_AFTER_MS + 1), now), true);
  assert.equal(isStopped("queued", ago(STUCK_AFTER_MS + 1), now), true);
});

test("stale: exactly at the limit is not yet stopped", () => {
  assert.equal(isStopped("running", ago(STUCK_AFTER_MS), now), false);
});

test("stale: a finished scan is never 'stopped', however old", () => {
  for (const status of ["succeeded", "failed", "canceled"]) assert.equal(isStopped(status, ago(10 * STUCK_AFTER_MS), now), false);
});

test("run again: not while an audit is alive", () => {
  assert.equal(canRunAgain("running", ago(60_000), now), false);
  assert.equal(canRunAgain("queued", ago(STUCK_AFTER_MS - 1), now), false);
});

test("run again: once it has been quiet for 20 minutes, and always when the audit is over", () => {
  assert.equal(canRunAgain("running", ago(STUCK_AFTER_MS), now), true);
  assert.equal(canRunAgain("queued", ago(STUCK_AFTER_MS + 1), now), true);
  for (const status of ["succeeded", "failed", "canceled"]) assert.equal(canRunAgain(status, ago(1000), now), true);
});

test("a lost audit and 'run again' agree: whatever the page calls stopped, the database lets you replace", () => {
  for (const age of [0, 5 * 60_000, STUCK_AFTER_MS, STUCK_AFTER_MS + 1, 3 * STUCK_AFTER_MS]) {
    const stopped = isStopped("running", ago(age), now);
    assert.equal(canRunAgain("running", ago(age), now), stopped || age >= STUCK_AFTER_MS);
  }
});
