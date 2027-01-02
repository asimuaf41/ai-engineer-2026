// The audit as separate pieces (Day 19), one per workflow step. Server only. run-audit.ts / run-audit-core.ts still run the whole
// audit in one go (scripts and tests use them); these pieces run the same work, one step at a time, so Inngest can resume after a crash.
//
// Rules for everything here (a step is stored and REPLAYED by the workflow):
//   * A step returns small facts only ({ ok, count, costUsd }), never findings, file contents or prompts.
//   * Every write is safe to repeat: findings are saved by fingerprint (upsert), and agent cost is ADDED per model step on purpose,
//     because a retried agent really costs money twice and the budget must see both.
//   * Errors carry a name and a database code only, never code from the customer's repo.
import "server-only";
import { isAuditAIConfigured } from "@/env";
import { AUDIT_MODELS, auditModelKeyFor } from "@/lib/ai/models";
import { recordAudit } from "@/lib/audit";
import { runSpecialistLive } from "@/lib/audit/agents/live";
import { agentStepId } from "@/lib/audit/audit-steps";
import { SPECIALISTS } from "@/lib/audit/agents/specialists";
import type { SpecialistInputs } from "@/lib/audit/agents/types";
import type { Area } from "@/lib/audit/catalog";
import { finishScan, loadAuditInputs, loadLiveApp, recordAuditUsage, saveFindings, setLiveDetails, updateAgentRun } from "@/lib/audit/db";
import { createBudgetGuard, unrecordedUsd } from "@/lib/audit/budget-guard";
import { AUDIT_ABORT_MS, AUDIT_BUDGET_USD, LIVE_GRACE_MS, LIVE_STEP_MS, mergeFindings } from "@/lib/audit/merge";
import { within } from "@/lib/audit/run-audit-core";
import { runRules } from "@/lib/audit/rules";
import { AREA_LABEL } from "@/lib/audit/view-model";
import { proveFindings } from "@/lib/live/prove";
import { addAgentCost, agentRunStatuses, readScan, readStepAttempt, recordAgentAttempt, scanCost } from "@/lib/runs/db";

export type StepScope = { orgId: string; appId: string; scanId: string; indexId: string };

export const NO_AI = "AI review isn't switched on yet, so only the rule checks ran.";
export const OUT_OF_BUDGET = "The audit reached its cost limit before this check could start.";
const NO_AGENT_RAN = "The audit ran out of time or budget before any AI check could run. The rule checks ran, but please run the audit again.";
const NO_AGENT_WORKED = "None of the AI checks could finish. The rule checks ran, but please run the audit again.";
const LIVE_FAILED = "Live checks didn't finish this time. Your code results are complete.";

const agentFailureText = (area: Area) => `The ${AREA_LABEL[area].toLowerCase()} check stopped before it finished. Try again in a few minutes.`;

// Only a short, safe description of an error goes to the logs: its name and database code, never its message (that can carry code).
export const describe = (error: unknown) => `${error instanceof Error ? error.name : "unknown"} code=${(error as { code?: unknown } | null)?.code ?? "none"}`;

// Reads the index again and runs the rules. They are plain code (no AI, no I/O), so running them again gives the same findings.
async function loadAndRunRules(scope: StepScope) {
  const inputs = await loadAuditInputs({ orgId: scope.orgId, appId: scope.appId, indexId: scope.indexId });
  return { inputs, ruleFindings: runRules(inputs) };
}

// Step "rules": the nine rule checks. Saved at once, so they survive whatever happens next.
export async function runRulesStep(scope: StepScope): Promise<{ ok: true; count: number }> {
  const { ruleFindings } = await loadAndRunRules(scope);
  await saveFindings({ orgId: scope.orgId, appId: scope.appId, scanId: scope.scanId, findings: ruleFindings });
  return { ok: true, count: ruleFindings.length };
}

// `reason` is a fixed code, never model or tool text: a step result is stored in the workflow history.
// `retryAfterS` is set only when the provider was busy (rate limit, overloaded): the workflow may wait that long and try once more.
export type AgentStepResult = { ok: boolean; count: number; costUsd: number; skipped?: true; reason?: "no_ai" | "budget"; retryAfterS?: number | null };

// Step "agent:<area>": one AI specialist. It saves ITS OWN findings; its cost is counted live against the audit's shared budget.
// Skips (and says why) when AI is off or the audit already spent its budget. Throws when the agent breaks, so the workflow can retry.
export async function runOneAgentStep(scope: StepScope, area: Area): Promise<AgentStepResult> {
  const { orgId, appId, scanId, indexId } = scope;
  const skip = async (reason: "no_ai" | "budget"): Promise<AgentStepResult> => {
    await updateAgentRun({ orgId, scanId, agent: area, patch: { status: "skipped", error: reason === "no_ai" ? NO_AI : OUT_OF_BUDGET, finishedAt: new Date() } });
    return { ok: false, count: 0, costUsd: 0, skipped: true, reason };
  };
  if (!isAuditAIConfigured()) return skip("no_ai");
  if ((await scanCost({ orgId, scanId })) >= AUDIT_BUDGET_USD) return skip("budget");

  const config = SPECIALISTS[area];
  const { inputs, ruleFindings } = await loadAndRunRules(scope);
  const specialistInputs: SpecialistInputs = { orgId, appId, indexId, files: inputs.files, chunksByPath: inputs.chunksByPath, ruleFindings };

  await updateAgentRun({ orgId, scanId, agent: area, patch: { status: "running", startedAt: new Date(), model: AUDIT_MODELS[auditModelKeyFor(area)].id, promptVersion: config.prompt.version } });

  // The whole audit shares ONE budget, counted live: each model step's cost is written to the database as it ends and the answer is the
  // total of ALL five reviews. This agent stops itself when that total passes the budget. A crash loses nothing already written.
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), AUDIT_ABORT_MS);
  const guard = createBudgetGuard({
    budgetUsd: AUDIT_BUDGET_USD,
    addCost: (usd) => addAgentCost({ orgId, scanId, agent: area, costUsd: usd }),
    abort: () => controller.abort(),
    onWriteError: (error) => console.warn(`[audit] could not count a cost: ${describe(error)} scan=${scanId} agent=${area}`),
  });
  let result;
  try {
    // Only a label on the trace: a failure to read it must not stop the agent.
    const attempt = await readStepAttempt({ orgId, scanId, step: agentStepId(area) }).catch(() => 1);
    result = await runSpecialistLive(config, specialistInputs, controller.signal, guard.onStepCost, { scan: { scanId, attempt, isEval: false } });
  } finally {
    clearTimeout(timer);
    await guard.flush();
  }

  // The tokens (added, never replaced) and whatever cost could NOT be written step by step (normally $0), so the bill is complete even
  // if saving the findings fails next.
  await recordAgentAttempt({
    orgId,
    scanId,
    agent: area,
    usage: {
      steps: result.steps,
      inputTokens: result.usage.inputTokens,
      outputTokens: result.usage.outputTokens,
      cachedTokens: result.usage.inputTokenDetails.cacheReadTokens,
      costUsd: unrecordedUsd(result.costUsd, guard),
      model: result.model,
      promptVersion: result.promptVersion,
    },
  });
  const tokens = result.usage.inputTokens + result.usage.outputTokens;
  if (tokens > 0 || result.costUsd > 0) await recordAuditUsage({ orgId, appId, scanId, agent: area, promptVersion: result.promptVersion, tokens, costUsd: result.costUsd });

  // Merge against the rule findings, so an agent never repeats a rule. Saving is an upsert by fingerprint: safe to repeat.
  const merged = mergeFindings(ruleFindings, result.findings);
  await saveFindings({ orgId, appId, scanId, findings: merged.agentFindings });

  // Status only: cost and tokens are NOT set here (updateAgentRun would replace them; recordAgentAttempt added them).
  await updateAgentRun({
    orgId,
    scanId,
    agent: area,
    patch: { status: result.status, findingsCount: result.findings.length, droppedCount: result.dropped, finishedAt: new Date(), ...(result.error ? { error: result.error } : {}) },
  });
  return { ok: result.status === "succeeded", count: merged.agentFindings.length, costUsd: result.costUsd, ...(result.retryAfterS !== undefined ? { retryAfterS: result.retryAfterS } : {}) };
}

// The last try of an agent failed: close its row with a plain message (the workflow marks the step "failed" itself).
export async function markAgentFailed(scope: StepScope, area: Area): Promise<string> {
  const message = agentFailureText(area);
  await updateAgentRun({ orgId: scope.orgId, scanId: scope.scanId, agent: area, patch: { status: "failed", error: message, finishedAt: new Date() } });
  return message;
}

// Step "live" (Day 17): prove what we can against the running app, in at most 60 s. Does nothing when live checks are switched off.
export async function runLiveStep(scope: StepScope): Promise<{ ok: true; ran: boolean }> {
  const { orgId, appId, scanId } = scope;
  const app = await loadLiveApp({ orgId, appId });
  if (!app?.liveChecksEnabled) return { ok: true, ran: false };
  await within(proveFindings({ orgId, appId, scanId, timeMs: LIVE_STEP_MS }), LIVE_STEP_MS + LIVE_GRACE_MS);
  return { ok: true, ran: true };
}

// The live step failed twice: record it on the scan. Live checks never fail an audit.
export async function markLiveFailed(scope: StepScope, ms: number): Promise<void> {
  await setLiveDetails({ orgId: scope.orgId, scanId: scope.scanId, status: "failed", message: LIVE_FAILED, ms });
}

export const LIVE_FAILED_DETAIL = LIVE_FAILED;

// Step "finish": the score. An audit where AI is on and not one agent succeeded is a failed audit, never a score (audit rule 8).
// Safe to repeat: finish_scan refuses a scan that is not running; then we read where it stands, and "succeeded" is fine.
export async function finishAuditStep(scope: StepScope): Promise<{ ok: boolean; status: "succeeded" | "failed"; score: number }> {
  const { orgId, appId, scanId } = scope;
  const agents = await agentRunStatuses({ orgId, scanId });
  const noAgentWorked = isAuditAIConfigured() && !agents.some((agent) => agent.status === "succeeded");
  const status = noAgentWorked ? "failed" : "succeeded";
  const failureText = agents.every((agent) => agent.status === "skipped") ? NO_AGENT_RAN : NO_AGENT_WORKED;

  let score: number;
  try {
    score = await finishScan({ orgId, scanId, status, ...(noAgentWorked ? { error: failureText } : {}) });
  } catch (error) {
    const scan = await readScan({ orgId, scanId });
    if (scan?.status !== "succeeded" && scan?.status !== "failed") throw error;
    // Already closed by an earlier try of this step.
    return { ok: scan.status === "succeeded", status: scan.status, score: scan.score ?? 0 };
  }

  // Never throws (it logs its own failure).
  const cost = await scanCost({ orgId, scanId });
  await recordAudit({ orgId, actorId: null, action: "audit.finished", metadata: { scan_id: scanId, app_id: appId, status, score, agents_run: agents.filter((a) => a.status === "succeeded").length, cost_usd: cost } });
  return { ok: status === "succeeded", status, score };
}
