import assert from "node:assert/strict";
import { test } from "node:test";
import { AUDIT_MODEL_BY_AREA, AUDIT_MODELS, costOfModel, modelKeyForArea } from "./audit-models-core.ts";
import { auditProviderOptionsFor } from "@repo/ai/audit-options";
import { AUDIT_MODEL_IDS } from "@repo/ai/models";
import { AREAS } from "../audit/catalog.ts";

test("sonnet: 1M input and 1M output tokens cost $12", () => {
  assert.equal(costOfModel(AUDIT_MODELS.sonnet, { inputTokens: 1_000_000, outputTokens: 1_000_000 }), 12);
});

test("every audit agent is on haiku; the development override moves all of them, but never in production", () => {
  assert.deepEqual(Object.keys(AUDIT_MODEL_BY_AREA).sort(), [...AREAS].sort());
  for (const area of AREAS) {
    assert.equal(modelKeyForArea(area, undefined, false), "haiku");
    assert.equal(modelKeyForArea(area, "sonnet", false), "sonnet");
    assert.equal(modelKeyForArea(area, "sonnet", true), "haiku");
  }
});

// The usage from the brief: 100,000 input tokens in all, 80,000 of them cache reads (so 20,000 plain), and 5,000 output tokens.
const usage = { inputTokens: 100_000, outputTokens: 5_000, inputTokenDetails: { noCacheTokens: 20_000, cacheReadTokens: 80_000, cacheWriteTokens: 0 } };

test("haiku: 100k input (80k cache read) + 5k output costs $0.0053", () => {
  // Exactly 100,000 input tokens is NOT "over 100K", so the base prices apply (per 1M tokens: $0.10 input, $0.01 cache read, $0.50 output):
  //   plain input   20,000 x 0.10 / 1M = 0.0020
  //   cache read    80,000 x 0.01 / 1M = 0.0008
  //   output         5,000 x 0.50 / 1M = 0.0025
  //   total                              0.0053
  assert.equal(costOfModel(AUDIT_MODELS.haiku, usage), 0.0053);
});

test("sonnet: the same call costs $0.098", () => {
  // 20,000 x 2 / 1M = 0.04, 80,000 x 0.10 / 1M = 0.008, 5,000 x 10 / 1M = 0.05  ->  0.098
  assert.equal(costOfModel(AUDIT_MODELS.sonnet, usage), 0.098);
});

test("opus: the same call costs $0.196", () => {
  // 20,000 x 4 / 1M = 0.08, 80,000 x 0.20 / 1M = 0.016, 5,000 x 20 / 1M = 0.10  ->  0.196
  assert.equal(costOfModel(AUDIT_MODELS.opus, usage), 0.196);
});

test("haiku over 100k input tokens uses the higher prices for the whole request", () => {
  // 150,000 input (100,000 cache read + 50,000 plain), 2,000 output, per 1M: $0.50 input, $0.05 cache read, $2.50 output
  //   50,000 x 0.50 / 1M = 0.025,  100,000 x 0.05 / 1M = 0.005,  2,000 x 2.50 / 1M = 0.005  ->  0.035
  const big = { inputTokens: 150_000, outputTokens: 2_000, inputTokenDetails: { noCacheTokens: 50_000, cacheReadTokens: 100_000, cacheWriteTokens: 0 } };
  assert.equal(costOfModel(AUDIT_MODELS.haiku, big), 0.035);
  // 100,001 is already over the line (the cache reads count toward it).
  assert.ok(costOfModel(AUDIT_MODELS.haiku, { inputTokens: 100_001, outputTokens: 0 }) > costOfModel(AUDIT_MODELS.haiku, { inputTokens: 100_000, outputTokens: 0 }) * 4);
});

test("cache writes are priced apart from plain input", () => {
  // Sonnet: 10,000 cache-write tokens x 2.50 / 1M = 0.025 (plain input would have been 0.02), 1,000 output x 10 / 1M = 0.01  ->  0.035
  const written = { inputTokens: 10_000, outputTokens: 1_000, inputTokenDetails: { noCacheTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 10_000 } };
  assert.equal(costOfModel(AUDIT_MODELS.sonnet, written), 0.035);
});

test("missing numbers count as zero, and a call with no details is all plain input", () => {
  assert.equal(costOfModel(AUDIT_MODELS.haiku, {}), 0);
  assert.equal(costOfModel(AUDIT_MODELS.sonnet, { inputTokens: 1_000_000, outputTokens: 0 }), 2);
});

test("the ids come from @repo/ai and the fallback is for sonnet and opus only", () => {
  // The ids are written in one file only (@repo/ai/models); here they must simply be the same values.
  for (const key of ["haiku", "sonnet", "opus"] as const) {
    assert.equal(AUDIT_MODELS[key].id, AUDIT_MODEL_IDS[key]);
    assert.match(AUDIT_MODELS[key].id, new RegExp(`^claude-${key}-`));
  }
  const haiku = auditProviderOptionsFor("haiku").anthropic;
  assert.deepEqual(haiku, { effort: "medium", thinking: { type: "adaptive" }, cacheControl: { type: "ephemeral" } });
  for (const key of ["sonnet", "opus"] as const) {
    const options = auditProviderOptionsFor(key).anthropic;
    assert.equal(options.effort, "medium");
    assert.deepEqual(options.thinking, { type: "adaptive" });
    assert.deepEqual(options.cacheControl, { type: "ephemeral" });
    assert.ok("fallbacks" in options && "anthropicBeta" in options);
    assert.equal(options.fallbacks, "default");
    assert.deepEqual(options.anthropicBeta, ["server-side-fallback-2026-07-01"]);
  }
});
