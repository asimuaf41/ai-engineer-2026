import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { classifyPrFailure, DEFAULT_PR_WAIT_S, MAX_PR_WAIT_S } from "./classify.ts";

const http = (status: number, headers: Record<string, string | number> = {}) => Object.assign(new Error("x"), { status, response: { headers } });

describe("classifyPrFailure", () => {
  it("gives up on 401 and 404", () => {
    assert.deepEqual(classifyPrFailure(http(401)), { action: "fatal", status: 401 });
    assert.deepEqual(classifyPrFailure(http(404)), { action: "fatal", status: 404 });
  });
  it("waits as long as GitHub says (cut at the maximum)", () => {
    assert.deepEqual(classifyPrFailure(http(403, { "retry-after": "45" })), { action: "wait", seconds: 45 });
    assert.deepEqual(classifyPrFailure(http(429, { "retry-after": 9999 })), { action: "wait", seconds: MAX_PR_WAIT_S });
  });
  it("a 429 without a header waits the default; a 403 without one is not a rate limit", () => {
    assert.deepEqual(classifyPrFailure(http(429)), { action: "wait", seconds: DEFAULT_PR_WAIT_S });
    assert.deepEqual(classifyPrFailure(http(403)), { action: "retry", status: 403 });
  });
  it("retries 5xx, timeouts and anything unknown", () => {
    assert.deepEqual(classifyPrFailure(http(502)), { action: "retry", status: 502 });
    assert.deepEqual(classifyPrFailure(new Error("socket hang up")), { action: "retry" });
    assert.deepEqual(classifyPrFailure("nope"), { action: "retry" });
  });
});
