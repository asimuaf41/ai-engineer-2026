import assert from "node:assert/strict";
import { test } from "node:test";
import { DB_CLEANUP_MS, STALE_AUDIT_MS, canRunAgain, isStopped } from "./stale.ts";

const now = new Date("2026-12-01T12:00:00Z");
const ago = (ms: number) => new Date(now.getTime() - ms).toISOString();

test("stale: the limit is longer than the 280 s the audit allows itself", () => {
  assert.ok(STALE_AUDIT_MS > 280_000 + 20_000);
});

test("stale: a running audit started a minute ago is still going", () => {
  assert.equal(isStopped("running", ago(60_000), now), false);
});

test("stale: a running audit older than the limit was cut off, queued too", () => {
  assert.equal(isStopped("running", ago(STALE_AUDIT_MS + 1), now), true);
  assert.equal(isStopped("queued", ago(STALE_AUDIT_MS + 1), now), true);
});

test("stale: exactly at the limit is not yet stopped", () => {
  assert.equal(isStopped("running", ago(STALE_AUDIT_MS), now), false);
});

test("stale: a finished scan is never 'stopped', however old", () => {
  for (const status of ["succeeded", "failed", "canceled"]) assert.equal(isStopped(status, ago(10 * STALE_AUDIT_MS), now), false);
});

test("run again: not while an audit is running, even one that looks stopped (the database would refuse)", () => {
  assert.equal(canRunAgain("running", ago(60_000), now), false);
  assert.equal(canRunAgain("running", ago(STALE_AUDIT_MS + 1), now), false);
  assert.equal(canRunAgain("queued", ago(DB_CLEANUP_MS - 1), now), false);
});

test("run again: after the database's 30 minutes, or when the audit is over", () => {
  assert.equal(canRunAgain("running", ago(DB_CLEANUP_MS), now), true);
  for (const status of ["succeeded", "failed", "canceled"]) assert.equal(canRunAgain(status, ago(1000), now), true);
});

test("run again: the page limit is never shorter than the database's", () => {
  assert.ok(DB_CLEANUP_MS > STALE_AUDIT_MS);
});
