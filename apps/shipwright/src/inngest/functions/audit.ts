// The audit as a durable workflow (Day 19). Every step is saved by Inngest when it finishes, so a crash, a deploy or a timeout resumes
// from the last finished step instead of starting over. The database (run_steps) shows the founder where it is.
//
// Rules: code with side effects lives inside step.run (a replay must not repeat it); nothing here reads the clock or makes random ids;
// a step returns small facts only, never findings, files or prompts (they are stored and replayed).
// Retry decisions use the step's own start count in the database (run_steps.attempt), never the engine's counter.
import { RetryAfterError } from "inngest";
import { AREAS, type Area } from "@/lib/audit/catalog";
import { agentStepId } from "@/lib/audit/audit-steps";
import { describe, finishAuditStep, LIVE_FAILED_DETAIL, markAgentFailed, markLiveFailed, runLiveStep, runOneAgentStep, runRulesStep, type StepScope } from "@/lib/audit/steps";
import { claimScan, DuplicateRunError, failScan, readScan, readStepAttempt, setRunStep } from "@/lib/runs/db";
import { retryWaitSeconds, shouldRetry } from "@/lib/runs/retry";
import { tracked, type TrackDeps } from "@/lib/runs/tracked";
import { stopIfBillingBlock } from "@/inngest/billing-stop";
import { runChannel } from "@/inngest/channels";
import { inngest } from "@/inngest/client";
import { auditCancelRequested, auditRequested, auditRequestedSchema } from "@/inngest/events";

// A nudge must never fail an audit: the page reads the database anyway.
async function nudge(scanId: string, step: string, status: string): Promise<void> {
  try {
    await inngest.realtime.publish(runChannel({ kind: "scan", id: scanId }).changed, { step, status });
  } catch (error) {
    console.warn(`[audit] nudge failed: ${describe(error)} scan=${scanId}`);
  }
}

type Claim = { proceed: false } | { proceed: true; indexId: string };

export const auditWorkflow = inngest.createFunction(
  {
    id: "run-audit",
    triggers: auditRequested,
    retries: 3,
    idempotency: "event.data.scanId",
    concurrency: [{ key: "event.data.orgId", limit: 2 }],
    cancelOn: [{ event: auditCancelRequested, if: "async.data.scanId == event.data.scanId" }],
    // Every retry failed. Close the scan with a plain message (safe to run twice) and log what broke, by name and code only.
    onFailure: async ({ event, error }) => {
      const data = auditRequestedSchema.safeParse(event.data.event.data);
      console.error(`[audit] workflow failed: ${describe(error)} scan=${data.success ? data.data.scanId : "unknown"}`);
      if (!data.success) return;
      await failScan({ orgId: data.data.orgId, scanId: data.data.scanId, error: "This audit failed. Please run it again." });
    },
  },
  async ({ event, step, runId }) => {
    const { orgId, appId, scanId } = event.data;
    const trackDeps: TrackDeps = {
      setStep: (stepId, status, detail) => setRunStep({ orgId, kind: "scan", runId: scanId, step: stepId, status, ...(detail ? { detail } : {}) }),
      nudge: (stepId, status) => nudge(scanId, stepId, status),
    };

    // 1. claim: queued -> running. Same run again is fine; another run owning the scan, or a scan that is already over, ends quietly.
    const claim = await step.run("claim", async (): Promise<Claim> => {
      let status: string;
      try {
        status = await claimScan({ orgId, scanId, runId });
      } catch (error) {
        if (error instanceof DuplicateRunError) return { proceed: false };
        stopIfBillingBlock(error); // a plan or limit refusal: retrying can't change it
        throw error;
      }
      if (status !== "running") return { proceed: false };
      const scan = await readScan({ orgId, scanId });
      // A queued scan always has its index (queue_scan sets it); without one there is nothing to audit.
      const indexId = scan?.indexId;
      if (!scan || scan.appId !== appId || !indexId) return { proceed: false };
      const result = await tracked(trackDeps, "claim", async () => indexId);
      return result.stopped ? { proceed: false } : { proceed: true, indexId: result.value };
    });
    if (!claim.proceed) return { ended: "not_running" as const };
    const scope: StepScope = { orgId, appId, scanId, indexId: claim.indexId };

    // 2. rules
    const rules = await step.run("rules", () => tracked(trackDeps, "rules", () => runRulesStep(scope)));
    if (rules.stopped) return { ended: "stopped" as const };

    // 3. the five agents, at the same time. Each saves its own findings and returns { ok, count, costUsd } only.
    const agentWork = (area: Area) => async () => {
      const stepId = agentStepId(area);
      // Only runOneAgentStep is inside the try (the model run AND saving its results); moving the step's status is outside it, so a
      // hiccup there never re-runs a paid agent. If a save inside runOneAgentStep fails, the retry pays again, but every model step's cost
      // was already counted live, so the budget and the bill stay honest. (Splitting "run" from "save" is a possible later improvement.)
      // "Retry or give up" comes from how many times the step STARTED (run_steps.attempt), so it does not depend on how the engine counts.
      let result;
      try {
        result = await runOneAgentStep(scope, area);
      } catch (error) {
        console.warn(`[audit] agent ${area} failed: ${describe(error)} scan=${scanId}`);
        stopIfBillingBlock(error); // a plan or limit refusal: retrying can't change it
        if (shouldRetry(await readStepAttempt({ orgId, scanId, step: stepId }))) {
          await trackDeps.setStep(stepId, "retrying", "Trying again");
          throw error;
        }
        const message = await markAgentFailed(scope, area);
        await trackDeps.setStep(stepId, "failed", message);
        return { ok: false, count: 0, costUsd: 0 };
      }
      // The provider was just busy (rate limit, overloaded): wait a little and try once more. Its cost is already counted.
      if (!result.ok && !result.skipped && result.retryAfterS !== undefined && shouldRetry(await readStepAttempt({ orgId, scanId, step: stepId }))) {
        const wait = retryWaitSeconds(result.retryAfterS);
        await trackDeps.setStep(stepId, "retrying", `Busy right now. Trying again in ${wait} s`);
        throw new RetryAfterError("The AI provider was busy.", wait * 1000);
      }
      if (result.skipped) await trackDeps.setStep(stepId, "skipped", result.reason === "budget" ? "Budget reached" : "AI review isn't switched on");
      else if (!result.ok) await trackDeps.setStep(stepId, "failed", "This check couldn't finish.");
      return result;
    };
    const agents = await Promise.all(AREAS.map((area) => step.run(agentStepId(area), () => tracked(trackDeps, agentStepId(area), agentWork(area)))));
    if (agents.some((agent) => agent.stopped)) return { ended: "stopped" as const };

    // 4. live proof (Day 17). It can never fail the audit: after one retry it is recorded as failed and the audit goes on.
    const live = await step.run("live", () =>
      tracked(trackDeps, "live", async () => {
        const startedAt = Date.now(); // inside the step, so a replay never reads the clock
        try {
          return await runLiveStep(scope);
        } catch (error) {
          console.warn(`[audit] live checks failed: ${describe(error)} scan=${scanId}`);
          if (shouldRetry(await readStepAttempt({ orgId, scanId, step: "live" }))) {
            await trackDeps.setStep("live", "retrying", "Trying again");
            throw error;
          }
          await markLiveFailed(scope, Date.now() - startedAt);
          await trackDeps.setStep("live", "failed", LIVE_FAILED_DETAIL);
          return { ok: false, ran: false };
        }
      }),
    );
    if (live.stopped) return { ended: "stopped" as const };

    // 5. finish: the score.
    const finish = await step.run("finish", () => tracked(trackDeps, "finish", () => finishAuditStep(scope)));
    if (finish.stopped) return { ended: "stopped" as const };
    return { ended: "finished" as const, status: finish.value.status };
  },
);
