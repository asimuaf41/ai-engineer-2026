// Making a fix, and opening its pull request, as durable workflows (Day 19, part 4). Every step is saved by Inngest when it finishes, so a
// crash, a deploy or a GitHub hiccup resumes instead of starting over, and the database (fix_prs + run_steps) says where it stands.
//
// Rules: code with side effects lives inside step.run; a step returns small facts only (never code or a diff); never two pull requests
// for one fix (open-pr asks GitHub "does the branch / PR exist?" before every write, and the event id and the idempotency key stop a
// duplicate job); never a pull request from a stale fix (checked twice, the second time right before writing); never an "approved" fix
// that waits for ever (onFailure here, and the sweeper). Logs: ids, step names and a GitHub status number. Never a token or code.
import { NonRetriableError, RetryAfterError } from "inngest";
import { addRunSteps, readFixStepAttempt, setRunStep } from "@/lib/runs/db";
import { flushTraces } from "@/lib/observability/flush";
import { checkFixFresh, openFixPr, openFixPrForWorkflow } from "@/lib/fix/github/open-pr";
import { classifyPrFailure } from "@/lib/fix/github/classify";
import { failFix, readFixStatus } from "@/lib/fix/db";
import { FixRunStopped, runFix, type FixStage } from "@/lib/fix/make-fix";
import { shouldRetry } from "@/lib/runs/retry";
import { tracked, type TrackDeps } from "@/lib/runs/tracked";
import type { StepDef } from "@/lib/runs/types";
import { inngest } from "@/inngest/client";
import { fixApproved, fixEventSchema, fixRequested } from "@/inngest/events";
import { stopIfBillingBlock } from "@/inngest/billing-stop";
import { nudgeRun } from "@/inngest/nudge";

export const MAKE_STEPS: StepDef[] = [
  { step: "read", label: "Reading your code" },
  { step: "write", label: "Writing the fix" },
  { step: "check", label: "Checking it" },
];
export const OPEN_PR_STEPS: StepDef[] = [
  { step: "stale_check", label: "Checking your code didn't change" },
  { step: "open_pr", label: "Opening the pull request" },
];

const MAKE_FAILED = "We couldn't make this fix. Please try again.";
export const PR_LOST_ACCESS = "Shipwright lost access to this repo. Reconnect GitHub.";
export const PR_FAILED = "We couldn't open the pull request. Please try again.";

const describe = (error: unknown): string => (error instanceof Error ? error.name : "unknown");

function trackDepsFor(orgId: string, fixId: string): TrackDeps {
  return {
    setStep: (step, status, detail) => setRunStep({ orgId, kind: "fix", runId: fixId, step, status, ...(detail ? { detail } : {}) }),
    nudge: (step, status) => nudgeRun("fix", fixId, step, status),
  };
}

// ───────────── make-fix ─────────────

export const makeFixWorkflow = inngest.createFunction(
  {
    id: "make-fix",
    triggers: fixRequested,
    retries: 2,
    idempotency: "event.data.fixId",
    concurrency: [{ key: "event.data.orgId", limit: 2 }],
    // Every try failed. Close the fix with a plain sentence, but only if nobody finished it meanwhile (safe to run twice).
    onFailure: async ({ event, error }) => {
      const data = fixEventSchema.safeParse(event.data.event.data);
      console.error(`[make-fix] failed: ${describe(error)} fix=${data.success ? data.data.fixId.slice(0, 8) : "unknown"}`);
      if (!data.success) return;
      const { orgId, fixId } = data.data;
      if ((await readFixStatus({ orgId, fixId })) === "generating") await failFix({ orgId, fixId, error: MAKE_FAILED });
    },
  },
  async ({ event, step }) => {
    const { orgId, fixId } = event.data;
    const deps = trackDepsFor(orgId, fixId);

    await step.run("prepare", () => addRunSteps({ orgId, fixId, steps: MAKE_STEPS }));

    // One durable step. The three lines the founder sees are display only: a crash inside starts this step again, and runFix first checks
    // that the fix is still "generating", so a fix that was already made is never made twice.
    return step.run("make", async () => {
      // How often "read" STARTED before (the database counts it): the first failure of a free template is tried again, the second is final.
      const tries = (await readFixStepAttempt({ orgId, fixId, step: "read" })) + 1;
      let current: FixStage | null = null;
      const onProgress = async (stage: FixStage): Promise<void> => {
        if (current && current !== stage) await deps.setStep(current, "done");
        if ((await deps.setStep(stage, "running")) === "stop") throw new FixRunStopped();
        await deps.nudge(stage, "running");
        current = stage;
      };
      try {
        const result = await runFix({ orgId, fixId, retry: shouldRetry(tries), onProgress });
        if (!result.ran) return { ended: result.status ?? "unknown" };
        if (result.status === "awaiting_approval") {
          // The fix is saved and shown for review now; the last line is still ours to close.
          if (current) await deps.setStep(current, "done");
          await deps.nudge("check", "done");
        } else {
          await deps.nudge("check", "failed"); // the fix is failed in the database: the page reads that
        }
        return { ended: result.status };
      } catch (error) {
        stopIfBillingBlock(error); // a plan or limit refusal: retrying can't change it
        if (current) await deps.setStep(current, "retrying", "Trying again");
        throw error;
      } finally {
        await flushTraces(); // this step does not use tracked()
      }
    });
  },
);

// ───────────── open-pr ─────────────

// One place decides what a GitHub error means for this job. It always throws.
async function failPr(error: unknown, ids: { orgId: string; fixId: string }): Promise<never> {
  const outcome = classifyPrFailure(error);
  console.warn(`[open-pr] ${outcome.action} ${"status" in outcome && outcome.status ? `status=${outcome.status}` : "seconds" in outcome ? `wait=${outcome.seconds}` : ""} name=${describe(error)} fix=${ids.fixId.slice(0, 8)}`);
  if (outcome.action === "fatal") {
    await failFix({ ...ids, error: PR_LOST_ACCESS }).catch((inner: unknown) => console.warn(`[open-pr] could not mark the fix failed: ${describe(inner)}`));
    throw new NonRetriableError(PR_LOST_ACCESS);
  }
  if (outcome.action === "wait") throw new RetryAfterError("GitHub asked us to wait.", outcome.seconds * 1000);
  // Inngest stores what is thrown: keep only a status, never GitHub's own text (it can name repos).
  throw new Error("status" in outcome && outcome.status ? `GitHub answered ${outcome.status}.` : `GitHub did not answer (${describe(error)}).`);
}

export const openPrWorkflow = inngest.createFunction(
  {
    id: "open-pr",
    triggers: fixApproved,
    retries: 4,
    idempotency: "event.data.fixId",
    // One pull-request job per repo at a time.
    concurrency: [{ key: "event.data.appId", limit: 1 }],
    onFailure: async ({ event, error }) => {
      const data = fixEventSchema.safeParse(event.data.event.data);
      console.error(`[open-pr] failed: ${describe(error)} fix=${data.success ? data.data.fixId.slice(0, 8) : "unknown"}`);
      if (!data.success) return;
      const { orgId, fixId } = data.data;
      if ((await readFixStatus({ orgId, fixId })) !== "approved") return;
      // GitHub may have opened the pull request while only OUR record of it failed. The opener finds an existing PR and records it (no 2nd PR).
      await openFixPr({ orgId, fixId }).catch(() => null);
      if ((await readFixStatus({ orgId, fixId })) === "approved") await failFix({ orgId, fixId, error: PR_FAILED });
    },
  },
  async ({ event, step }) => {
    const { orgId, fixId } = event.data;
    const ids = { orgId, fixId };
    const deps = trackDepsFor(orgId, fixId);

    await step.run("prepare", () => addRunSteps({ orgId, fixId, steps: OPEN_PR_STEPS }));

    // Read only. A fix whose code changed is failed as "stale" here, before anything is written.
    const fresh = await step.run("stale_check", () =>
      tracked(deps, "stale_check", async () => {
        try {
          return await checkFixFresh(ids);
        } catch (error) {
          await deps.setStep("stale_check", "retrying", "Trying again");
          return failPr(error, ids);
        }
      }),
    );
    if (fresh.stopped) return { ended: "stopped" as const };
    if (!fresh.value.ok) {
      // A stale or lost fix is already failed. One that stays approved (no connection, no permission) shows the reason on its step.
      if ((await readFixStatus(ids)) === "approved") await deps.setStep("stale_check", "failed", fresh.value.message);
      return { ended: "not_opened" as const };
    }

    // The only step that writes to GitHub. It finds an existing branch or pull request first, so running it twice opens one.
    const opened = await step.run("open_pr", () =>
      tracked(deps, "open_pr", async () => {
        let result;
        try {
          result = await openFixPrForWorkflow(ids);
        } catch (error) {
          await deps.setStep("open_pr", "retrying", "Trying again");
          return failPr(error, ids);
        }
        if (result.ok) return { opened: true as const };
        // A missing permission is not something a retry fixes: the fix stays approved and the person is shown how to allow it.
        if (result.needs === "permissions") {
          await deps.setStep("open_pr", "failed", "Shipwright is not allowed to open pull requests yet.");
          return { opened: false as const, needsPermissions: true as const };
        }
        // The fix itself was failed inside (stale, repo changed): nothing more to do. Otherwise it is a "try again later".
        if ((await readFixStatus(ids)) !== "approved") return { opened: false as const, needsPermissions: false as const };
        await deps.setStep("open_pr", "retrying", "Trying again");
        throw new Error("The pull request was not opened yet.");
      }),
    );
    if (opened.stopped) return { ended: "stopped" as const };
    return { ended: opened.value.opened ? ("opened" as const) : ("not_opened" as const) };
  },
);
