import assert from "node:assert/strict";
import { test } from "node:test";
import { createBudgetGuard, unrecordedUsd } from "./budget-guard.ts";

// One fake database shared by several agents: the same total, like the real scan_cost.
function sharedDb() {
  let total = 0;
  const writes: string[] = [];
  return {
    writes,
    add: (agent: string) => async (usd: number) => {
      writes.push(`${agent}:${usd}`);
      total += usd;
      return total;
    },
  };
}

test("five agents share one budget: the first to see the total pass it aborts, and the total stays near the budget", async () => {
  const db = sharedDb();
  const aborted = new Set<string>();
  const guards = ["a", "b", "c", "d", "e"].map((agent) => ({ agent, guard: createBudgetGuard({ budgetUsd: 2.5, addCost: db.add(agent), abort: () => aborted.add(agent) }) }));
  // Each agent spends $0.30 per step and stops once it is told to (worst case without sharing: 5 x 6 x 0.30 = 9.00).
  for (let step = 0; step < 6; step += 1) {
    for (const { agent, guard } of guards) if (!aborted.has(agent)) guard.onStepCost(0.3);
    await Promise.all(guards.map(({ guard }) => guard.flush()));
  }
  const spent = db.writes.reduce((sum, line) => sum + Number(line.split(":")[1]), 0);
  assert.equal(aborted.size, 5, "every agent is told to stop");
  assert.ok(spent >= 2.5, "the budget was reached");
  // A real agent stops after the step that crossed the limit, so what is written by then is at most one more step per agent.
  assert.ok(spent <= 2.5 + 5 * 0.3 + 1e-9);
});

test("writes go one at a time, in order", async () => {
  const order: number[] = [];
  let active = 0;
  let maxActive = 0;
  const guard = createBudgetGuard({
    budgetUsd: 10,
    abort: () => {},
    addCost: async (usd) => {
      active += 1;
      maxActive = Math.max(maxActive, active);
      await new Promise((resolve) => setTimeout(resolve, 5));
      order.push(usd);
      active -= 1;
      return 0;
    },
  });
  guard.onStepCost(1);
  guard.onStepCost(2);
  guard.onStepCost(3);
  await guard.flush();
  assert.deepEqual(order, [1, 2, 3]);
  assert.equal(maxActive, 1);
  assert.equal(guard.recordedUsd, 6);
});

test("a failed write stops the agent (fail closed), is reported once, and the unwritten money is known", async () => {
  let aborted = 0;
  const errors: unknown[] = [];
  let calls = 0;
  const guard = createBudgetGuard({
    budgetUsd: 10,
    abort: () => (aborted += 1),
    onWriteError: (error) => errors.push(error),
    addCost: async () => {
      calls += 1;
      if (calls === 2) throw new Error("database down");
      return 1;
    },
  });
  guard.onStepCost(0.1);
  guard.onStepCost(0.2);
  guard.onStepCost(0.4);
  await guard.flush();
  assert.equal(guard.writeFailed, true);
  assert.equal(aborted, 1);
  assert.equal(errors.length, 1);
  assert.equal(calls, 2, "no more writes after a failure");
  assert.equal(guard.recordedUsd, 0.1);
  assert.equal(unrecordedUsd(0.7, guard), 0.6);
});

test("under the budget nothing is aborted", async () => {
  let aborted = 0;
  const guard = createBudgetGuard({ budgetUsd: 2.5, abort: () => (aborted += 1), addCost: async () => 2.5 });
  guard.onStepCost(0.5);
  await guard.flush();
  assert.equal(aborted, 0, "exactly the budget is allowed; only MORE than it aborts");
});
