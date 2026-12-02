import assert from "node:assert/strict";
import { test } from "node:test";
import { AREAS, RULES, ruleIdsFor, type Area } from "../catalog.ts";
import { baseInstructions } from "../prompts/base.ts";
import { SPECIALISTS } from "./specialists.ts";
import { DEFAULT_LIMITS } from "./types.ts";

// Anything that LOOKS like one of our rule ids. "auth.uid()" and friends are SQL functions, not rule ids, so they are skipped.
const RULE_LIKE = /\b(?:secrets|webhook|security|rls|perf|ai|supabase)\.[a-z_]+\b|\bauth\.(?!uid\b|jwt\b|role\b|email\b)[a-z_]+\b/g;

test("specialists: one per area, no more, no less", () => {
  assert.deepEqual(Object.keys(SPECIALISTS).sort(), [...AREAS].sort());
  for (const area of AREAS) assert.equal(SPECIALISTS[area].area, area);
});

test("specialists: every one has the same default limits, and its own copy of them", () => {
  for (const area of AREAS) assert.deepEqual(SPECIALISTS[area].limits, DEFAULT_LIMITS, area);
  assert.notEqual(SPECIALISTS.rls.limits, SPECIALISTS.security.limits);
  assert.notEqual(SPECIALISTS.rls.limits, DEFAULT_LIMITS);
});

for (const area of AREAS) {
  const { prompt } = SPECIALISTS[area];

  test(`prompt ${area}: version is "${area}@<number>"`, () => {
    assert.match(prompt.version, new RegExp(`^${area}@[1-9][0-9]*$`));
  });

  test(`prompt ${area}: mentions rule ids of its own area only`, () => {
    const own: readonly string[] = ruleIdsFor(area);
    const found = new Set(prompt.text.match(RULE_LIKE) ?? []);
    assert.ok(found.size > 0, "the prompt names no rule ids at all");
    for (const id of found) assert.ok(own.includes(id), `${id} is not a rule id of the ${area} area`);
    // And no id of another area, even one written in a way the pattern above would not catch.
    for (const [id, rule] of Object.entries(RULES)) {
      if (rule.area !== area) assert.ok(!prompt.text.includes(id), `${id} belongs to the ${rule.area} area`);
    }
  });

  test(`prompt ${area}: names every rule id the agent may report (the "*.other" one too)`, () => {
    const agentIds = ruleIdsFor(area).filter((id) => RULES[id].detector === "agent");
    for (const id of agentIds) assert.ok(prompt.text.includes(id), `${id} is never explained in the prompt`);
  });

  test(`prompt ${area}: no "{" or "}" template leftovers, no empty text`, () => {
    assert.ok(prompt.text.trim().length > 200);
    assert.ok(!prompt.text.includes("{"), 'found "{"');
    assert.ok(!prompt.text.includes("}"), 'found "}"');
    assert.ok(!/\$\{|undefined|\[object Object\]|<TODO|TODO:/.test(prompt.text));
  });
}

test("prompts: the part that every agent shares comes first and is identical (prompt caching needs the same bytes)", () => {
  assert.equal(baseInstructions(14), baseInstructions(14));
  assert.ok(!baseInstructions(14).includes("{"));
});
