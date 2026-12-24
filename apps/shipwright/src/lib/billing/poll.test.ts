import assert from "node:assert/strict";
import test from "node:test";
import { nextPollDelayMs, POLL_EVERY_MS, POLL_MAX_TRIES, POLL_TOTAL_MS, pollPhase } from "./poll.ts";

test("every 2 seconds, 15 times: 30 seconds at most", () => {
  assert.equal(POLL_EVERY_MS, 2000);
  assert.equal(POLL_MAX_TRIES, 15);
  assert.equal(POLL_TOTAL_MS, 30_000);
});

test("it keeps asking until the 15th answer, then stops", () => {
  assert.equal(nextPollDelayMs(1), 2000);
  assert.equal(nextPollDelayMs(14), 2000);
  assert.equal(nextPollDelayMs(15), null);
  assert.equal(nextPollDelayMs(40), null);
});

test("the screen says 'confirming' until the last answer, then 'still confirming'", () => {
  assert.equal(pollPhase(0), "confirming");
  assert.equal(pollPhase(14), "confirming");
  assert.equal(pollPhase(15), "still_confirming");
});
