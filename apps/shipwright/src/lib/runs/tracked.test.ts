import assert from "node:assert/strict";
import { test } from "node:test";
import { tracked, type TrackDeps } from "./tracked.ts";
import type { StepResult, StepUpdate } from "./types.ts";

// A fake database: records every move, and answers "stop" for the moves listed in `stopOn`.
function fake(stopOn: StepUpdate[] = []) {
  const moves: string[] = [];
  const nudges: string[] = [];
  const deps: TrackDeps = {
    async setStep(step, status): Promise<StepResult> {
      moves.push(`${step}:${status}`);
      return stopOn.includes(status) ? "stop" : "ok";
    },
    async nudge(step, status) {
      nudges.push(`${step}:${status}`);
    },
  };
  return { deps, moves, nudges };
}

test("tracked: running, the work, done, and a nudge after each move", async () => {
  const { deps, moves, nudges } = fake();
  const result = await tracked(deps, "rules", async () => 7);
  assert.deepEqual(result, { stopped: false, value: 7 });
  assert.deepEqual(moves, ["rules:running", "rules:done"]);
  assert.deepEqual(nudges, ["rules:running", "rules:done"]);
});

test("tracked: 'stop' before the work means the work never runs", async () => {
  const { deps, moves } = fake(["running"]);
  let ran = false;
  const result = await tracked(deps, "rules", async () => {
    ran = true;
  });
  assert.deepEqual(result, { stopped: true });
  assert.equal(ran, false);
  assert.deepEqual(moves, ["rules:running"]);
});

test("tracked: 'stop' after the work (canceled meanwhile) ends the run, with no 'done' nudge", async () => {
  const { deps, nudges } = fake(["done"]);
  const result = await tracked(deps, "live", async () => 1);
  assert.deepEqual(result, { stopped: true });
  assert.deepEqual(nudges, ["live:running"]);
});

test("tracked: work that throws is not caught (Inngest retries it) and the step is never marked done", async () => {
  const { deps, moves } = fake();
  await assert.rejects(
    tracked(deps, "agent:rls", async () => {
      throw new Error("boom");
    }),
    /boom/,
  );
  assert.deepEqual(moves, ["agent:rls:running"]);
});
