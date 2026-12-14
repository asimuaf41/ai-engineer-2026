import assert from "node:assert/strict";
import { test } from "node:test";
import { DEFAULT_RETRY_WAIT_S, MAX_RETRY_WAIT_S, retryWaitSeconds, shouldRetry } from "./retry.ts";

test("shouldRetry: one more try after the first failure, none after the second", () => {
  assert.deepEqual([0, 1, 2, 3].map(shouldRetry), [true, true, false, false]);
});

test("retryWaitSeconds: the provider's hint, bounded; a default when there is none", () => {
  assert.equal(retryWaitSeconds(undefined), DEFAULT_RETRY_WAIT_S);
  assert.equal(retryWaitSeconds(null), DEFAULT_RETRY_WAIT_S);
  assert.equal(retryWaitSeconds(0), DEFAULT_RETRY_WAIT_S);
  assert.equal(retryWaitSeconds(Number.NaN), DEFAULT_RETRY_WAIT_S);
  assert.equal(retryWaitSeconds(7.2), 8);
  assert.equal(retryWaitSeconds(900), MAX_RETRY_WAIT_S);
});
