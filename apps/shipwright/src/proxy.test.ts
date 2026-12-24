import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

// proxy.ts can't be imported here (it uses the "@/" alias), so the matcher string is read from the file and run as a regular expression.
const source = readFileSync(new URL("./proxy.ts", import.meta.url), "utf8");
const raw = /matcher:\s*\["(.+)"\]/.exec(source)?.[1];
assert.ok(raw, "found the matcher in proxy.ts");
const matcher = new RegExp(`^${JSON.parse(`"${raw}"`)}$`);

test("the proxy skips the Stripe webhook route, and only that route", () => {
  assert.equal(matcher.test("/api/billing/webhook"), false);
  assert.equal(matcher.test("/api/billing/webhook/"), false);
  // Not the same route: it must still get the session handling.
  assert.equal(matcher.test("/api/billing/webhooks"), true);
  assert.equal(matcher.test("/api/billing/portal"), true);
});

test("everything it skipped before is still skipped, and ordinary pages are still covered", () => {
  assert.equal(matcher.test("/api/inngest"), false);
  assert.equal(matcher.test("/api/chat"), false);
  assert.equal(matcher.test("/_next/static/chunk.js"), false);
  assert.equal(matcher.test("/logo.png"), false);
  assert.equal(matcher.test("/o/acme/apps"), true);
  assert.equal(matcher.test("/pricing"), true);
});
