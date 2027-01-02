// The privacy rule as tests: what must never reach a trace.
import assert from "node:assert/strict";
import { readdirSync, readFileSync } from "node:fs";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { mask } from "./mask.ts";
import { aiTelemetry } from "./telemetry.ts";

test("mask: every kind of key and an email are replaced", () => {
  // Built from parts, so no scanner reads them as real keys.
  const body = "A1b2C3d4E5f6G7h8";
  const keys = ["sk-", "sk-ant-api03-", "sk_live_", "sk_test_", "whsec_", "sb_secret_", "pk-lf-", "sk-lf-"].map((prefix) => `${prefix}${body}`);
  keys.push(["eyJhbGciOiJIUzI1NiJ9", "eyJyb2xlIjoiYW5vbiJ9", "c2lnbmF0dXJl"].join("."));
  for (const key of keys) assert.equal(mask(`key: ${key}!`), "key: [secret]!", key);
  assert.equal(mask("write to jane.doe+test@example.co.uk now"), "write to [email] now");
});

test("mask: normal text stays, and nested values are masked too", () => {
  const plain = "Ask-me-anything: the task-runner found 3 risks in src/app/api/route.ts";
  assert.equal(mask(plain), plain);
  assert.deepEqual(mask({ a: ["a@b.co", 3, null], b: { c: `sk_test_${"x".repeat(12)}` } }), { a: ["[email]", 3, null], b: { c: "[secret]" } });
});

test("aiTelemetry: a customer's audit and fix record nothing; the eval and the chat do", () => {
  const flags = (kind: "audit" | "fix" | "chat", isEval: boolean) => {
    const { recordInputs, recordOutputs } = aiTelemetry({ functionId: "x", kind, isEval });
    return [recordInputs, recordOutputs];
  };
  assert.deepEqual(flags("audit", false), [false, false]);
  assert.deepEqual(flags("fix", false), [false, false]);
  assert.deepEqual(flags("audit", true), [true, true]);
  assert.deepEqual(flags("chat", false), [true, true]);
});

// Once tracing is registered the AI SDK records inputs by default, so a call without aiTelemetry would send code to Langfuse.
test("every AI SDK call in the app passes aiTelemetry", () => {
  const root = fileURLToPath(new URL("../../", import.meta.url));
  const files = readdirSync(root, { recursive: true, encoding: "utf8" }).filter((file) => /\.tsx?$/.test(file) && !file.includes(".test.") && !file.endsWith("audit/fixtures.ts"));
  let calls = 0;
  for (const file of files) {
    const code = readFileSync(`${root}${file}`, "utf8").replace(/^\s*\/\/.*$/gm, "");
    const here = code.match(/\b(?:generateText|streamText|generateObject|streamObject|embedMany)\(\{/g)?.length ?? 0;
    calls += here;
    assert.equal(code.match(/telemetry: aiTelemetry\(/g)?.length ?? 0, here, `${file}: every AI call needs telemetry: aiTelemetry(...)`);
  }
  assert.ok(calls >= 3, "the scan found fewer calls than the app has");
});

test("mask: GitHub, Supabase and restricted Stripe tokens, and database passwords", () => {
  for (const prefix of ["ghp_", "ghs_", "github_pat_", "sbp_", "rk_live_"]) assert.equal(mask(`t ${prefix}${"a1B2".repeat(5)}.`), "t [secret].", prefix);
  assert.equal(mask("postgresql://postgres:s3cr@tpw@localhost:5432/db"), "postgresql://postgres:[secret]@localhost:5432/db");
  assert.equal(mask("see https://example.com:443/a"), "see https://example.com:443/a");
});

test("mask: a very long message does not freeze the server", () => {
  const started = performance.now();
  for (const piece of ["a", "eyJ", "-eyJ", "sk-", "a@", "a.", "a://a:"]) mask(piece.repeat(Math.ceil(200_000 / piece.length)));
  assert.ok(performance.now() - started < 2_000, `took ${Math.round(performance.now() - started)} ms`);
});
