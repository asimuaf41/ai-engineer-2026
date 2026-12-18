// Run with: pnpm --filter mobile test (uses the tsx that apps/shipwright already has, so the phone app needs no test dependency).
import assert from "node:assert/strict";
import { test } from "node:test";
import { DEMO_REPORT } from "@repo/ai/shared";
import { parseRetryAfter, requestReport } from "./report-client.ts";

const URL = "https://example.test/api/v1/demo/report";
const json = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json", ...(init.headers ?? {}) }, ...init });
const answer = (response: Response): typeof fetch => async () => response;

test("200 with a valid report gives the report and its ETag", async () => {
  const result = await requestReport({ url: URL, client: "mobile/1.0.0", fetchImpl: answer(json(DEMO_REPORT, { headers: { etag: '"abc"' } })) });
  assert.equal(result.kind, "ok");
  if (result.kind === "ok") {
    assert.equal(result.etag, '"abc"');
    assert.equal(result.report.score.now, 80);
  }
});

test("a report in a shape this app doesn't know (v: 2) means 'update the app'", async () => {
  const result = await requestReport({ url: URL, client: "mobile/1.0.0", fetchImpl: answer(json({ ...DEMO_REPORT, v: 2 })) });
  assert.deepEqual(result, { kind: "update_app" });
});

test("valid JSON of the wrong shape also means 'update the app'", async () => {
  assert.deepEqual(await requestReport({ url: URL, client: "c", fetchImpl: answer(json({ hello: "world" })) }), { kind: "update_app" });
  assert.deepEqual(await requestReport({ url: URL, client: "c", fetchImpl: answer(json(null)) }), { kind: "update_app" });
});

test("a 200 that is not JSON (a hotel Wi-Fi page) is a bad connection, not an old app", async () => {
  const result = await requestReport({ url: URL, client: "c", fetchImpl: answer(new Response("<html>Log in to Wi-Fi</html>", { status: 200 })) });
  assert.deepEqual(result, { kind: "offline" });
});

test("304 keeps the report we have", async () => {
  const result = await requestReport({ url: URL, client: "c", etag: '"abc"', fetchImpl: answer(new Response(null, { status: 304 })) });
  assert.deepEqual(result, { kind: "not_modified" });
});

test("429 says busy and uses Retry-After, kept between 1 and 120 seconds", async () => {
  const busy = (retry?: string) => requestReport({ url: URL, client: "c", fetchImpl: answer(new Response("{}", { status: 429, headers: retry === undefined ? {} : { "retry-after": retry } })) });
  assert.deepEqual(await busy("12"), { kind: "busy", retryAfter: 12 });
  assert.deepEqual(await busy("0"), { kind: "busy", retryAfter: 1 });
  assert.deepEqual(await busy("99999"), { kind: "busy", retryAfter: 120 });
  assert.deepEqual(await busy(), { kind: "busy", retryAfter: 30 });
  assert.deepEqual(await busy("Wed, 21 Oct 2026 07:28:00 GMT"), { kind: "busy", retryAfter: 30 });
});

test("parseRetryAfter rounds up and never returns 0 or a huge wait", () => {
  assert.equal(parseRetryAfter("2.1"), 3);
  assert.equal(parseRetryAfter("-5"), 1);
  assert.equal(parseRetryAfter(""), 30);
  assert.equal(parseRetryAfter(null), 30);
});

test("a server error or a network error is 'offline', in our own calm words", async () => {
  assert.deepEqual(await requestReport({ url: URL, client: "c", fetchImpl: answer(new Response("boom", { status: 500 })) }), { kind: "offline" });
  const down: typeof fetch = async () => {
    throw new TypeError("Network request failed");
  };
  assert.deepEqual(await requestReport({ url: URL, client: "c", fetchImpl: down }), { kind: "offline" });
});

test("it gives up after the timeout, and says offline", async () => {
  const never: typeof fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    });
  const started = Date.now();
  const result = await requestReport({ url: URL, client: "c", fetchImpl: never, timeoutMs: 30 });
  assert.deepEqual(result, { kind: "offline" });
  assert.ok(Date.now() - started < 2000);
});

test("leaving the screen cancels the request", async () => {
  const controller = new AbortController();
  const never: typeof fetch = (_url, init) =>
    new Promise((_resolve, reject) => {
      init?.signal?.addEventListener("abort", () => reject(new DOMException("Aborted", "AbortError")));
    });
  const pending = requestReport({ url: URL, client: "c", fetchImpl: never, signal: controller.signal });
  controller.abort();
  assert.deepEqual(await pending, { kind: "offline" });
});

test("it sends the client name and If-None-Match, and never an Authorization header today", async () => {
  let seen: Headers | undefined;
  const spy: typeof fetch = async (_url, init) => {
    seen = new Headers(init?.headers);
    return json(DEMO_REPORT);
  };
  await requestReport({ url: URL, client: "mobile/9.9.9", etag: '"abc"', fetchImpl: spy });
  assert.equal(seen?.get("x-shipwright-client"), "mobile/9.9.9");
  assert.equal(seen?.get("if-none-match"), '"abc"');
  assert.equal(seen?.has("authorization"), false);
  await requestReport({ url: URL, client: "c", fetchImpl: spy });
  assert.equal(seen?.has("if-none-match"), false);
});

test("no answer ever carries the address or the server's text", async () => {
  const results = await Promise.all([
    requestReport({ url: URL, client: "c", fetchImpl: answer(new Response("secret server text", { status: 500 })) }),
    requestReport({ url: URL, client: "c", fetchImpl: answer(json({ v: 2 })) }),
    requestReport({ url: URL, client: "c", fetchImpl: async () => { throw new Error(`connect failed ${URL}`); } }),
  ]);
  for (const result of results) {
    const text = JSON.stringify(result);
    assert.ok(!text.includes("example.test") && !text.includes("secret"));
  }
});
