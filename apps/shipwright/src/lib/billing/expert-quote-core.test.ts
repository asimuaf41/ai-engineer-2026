import assert from "node:assert/strict";
import test from "node:test";
import { parseQuoteArgs } from "./expert-quote-core.ts";

const ID = "0b1c2d3e-aaaa-4bbb-8ccc-123456789abc";

test("a good quote becomes whole cents", () => {
  assert.deepEqual(parseQuoteArgs([ID, "499", " Fix the policy "]), { ok: true, value: { requestId: ID, cents: 49900, note: "Fix the policy" } });
  const half = parseQuoteArgs([ID, "499.50", "x"]);
  assert.ok(half.ok && half.value.cents === 49950);
  assert.ok(parseQuoteArgs([ID, "19.99", "x"]).ok === false, "under $50");
});

test("amounts that are not plain dollars are refused", () => {
  for (const usd of ["", "$499", "1,000", "499.999", "-5", "abc", "1e3", " 499"]) assert.equal(parseQuoteArgs([ID, usd, "x"]).ok, false, usd);
});

test("limits: $50 to $20,000, as in the database", () => {
  assert.equal(parseQuoteArgs([ID, "49.99", "x"]).ok, false);
  assert.equal(parseQuoteArgs([ID, "50", "x"]).ok, true);
  assert.equal(parseQuoteArgs([ID, "20000", "x"]).ok, true);
  assert.equal(parseQuoteArgs([ID, "20000.01", "x"]).ok, false);
});

test("the request id must be a uuid and the note is required and at most 2000 characters", () => {
  assert.equal(parseQuoteArgs(["nope", "499", "x"]).ok, false);
  assert.equal(parseQuoteArgs([ID, "499"]).ok, false);
  assert.equal(parseQuoteArgs([ID, "499", "   "]).ok, false);
  assert.equal(parseQuoteArgs([ID, "499", "x".repeat(2001)]).ok, false);
  assert.equal(parseQuoteArgs([ID, "499", "x".repeat(2000)]).ok, true);
});
