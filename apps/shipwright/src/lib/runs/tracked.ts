// The small wrapper every workflow step goes through (Day 19). Pure: the database and the realtime nudge are passed in, so the plain
// Node test runner can run it with fakes. The real ones are wired in src/inngest/functions/audit.ts.
//
// One tracked step: running -> your work -> done, and a nudge after each move. If the database says "stop" (the scan was canceled or
// failed meanwhile), the work is not done and the workflow must end quietly. Work that throws is NOT caught here: Inngest retries it.
import { flushTraces } from "../observability/flush.ts";
import type { StepResult, StepUpdate } from "./types.ts";

export type TrackDeps = {
  setStep(step: string, status: StepUpdate, detail?: string): Promise<StepResult>;
  nudge(step: string, status: StepUpdate): Promise<void>;
};

export type Tracked<T> = { stopped: true } | { stopped: false; value: T };

export async function tracked<T>(deps: TrackDeps, step: string, work: () => Promise<T>): Promise<Tracked<T>> {
  if ((await deps.setStep(step, "running")) === "stop") return { stopped: true };
  await deps.nudge(step, "running");
  let value: T;
  try {
    value = await work();
  } finally {
    await flushTraces(); // the host may freeze this function right after the step
  }
  // "ignored" here is fine: the work already moved the step to a final state itself (skipped or failed).
  if ((await deps.setStep(step, "done")) === "stop") return { stopped: true };
  await deps.nudge(step, "done");
  return { stopped: false, value };
}
