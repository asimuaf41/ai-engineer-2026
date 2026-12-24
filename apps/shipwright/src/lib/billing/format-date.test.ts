import assert from "node:assert/strict";
import test from "node:test";
import { FIRST_PAINT, formatDate } from "./format-date.ts";

test("first paint is a fixed UTC date (the same on the server and in the browser)", () => {
  assert.deepEqual(FIRST_PAINT, { locale: "en-US", timeZone: "UTC" });
  assert.equal(formatDate("2027-01-19T23:30:00Z"), "Jan 19, 2027");
});

test("the person's own locale and time zone change the text", () => {
  assert.equal(formatDate("2027-01-19T23:30:00Z", "en-US", "Asia/Karachi"), "Jan 20, 2027");
  assert.match(formatDate("2027-01-19T12:00:00Z", "de-DE", "UTC"), /19\.01\.2027/);
});

test("a bad date or an unknown locale never throws and never shows nothing", () => {
  assert.equal(formatDate("not a date"), "a date we couldn't read");
  assert.equal(formatDate("2027-01-19T12:00:00Z", "xx-INVALID-LOCALE-@@", "Nowhere/Land"), "Jan 19, 2027");
});
