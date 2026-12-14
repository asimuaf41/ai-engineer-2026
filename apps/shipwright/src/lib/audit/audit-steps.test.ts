import assert from "node:assert/strict";
import { test } from "node:test";
import { AUDIT_STEPS, agentStepId } from "./audit-steps.ts";
import { AREAS } from "./catalog.ts";

test("steps: claim first, rules second, then every agent, then live and finish", () => {
  const ids = AUDIT_STEPS.map((s) => s.step);
  assert.deepEqual(ids, ["claim", "rules", ...AREAS.map(agentStepId), "live", "finish"]);
  assert.equal(AREAS.length, 5); // the audit has five agents, not four
});

test("steps: every id and label passes the database checks (run_steps)", () => {
  for (const { step, label } of AUDIT_STEPS) {
    assert.match(step, /^[a-z][a-z0-9_:.-]{1,40}$/, step);
    assert.ok(label.length >= 1 && label.length <= 80, label);
  }
  assert.equal(new Set(AUDIT_STEPS.map((s) => s.step)).size, AUDIT_STEPS.length); // no duplicates (unique index)
  assert.ok(AUDIT_STEPS.length <= 50); // queue_scan accepts 1 to 50 steps
});
