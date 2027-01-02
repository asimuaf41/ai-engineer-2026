// runSpecialist: runs ONE audit agent from the first message to a result. Pure (the model, the prices and the data reads are passed in),
// so unit tests drive it with a scripted model. The real wiring is in live.ts.
//
// The loop ends when the model calls finish, or a limit is reached (steps, cost, findings, time). Ending by a limit is normal and
// keeps the findings so far. It only FAILS when the check could not be done: an API error, a timeout with nothing found, or a refusal
// (a refusal is never read as "no issues").
import { APICallError, LoadAPIKeyError, RetryError, generateText, hasToolCall, isStepCount, type LanguageModelUsage } from "ai";
import { aiTelemetry } from "../../observability/telemetry.ts";
import { baseInstructions } from "../prompts/base.ts";
import { buildFirstMessage } from "./first-message.ts";
import { makeAuditTools } from "./tools.ts";
import type { AgentResult, AgentUsage, RunOptions, SpecialistConfig, SpecialistInputs } from "./types.ts";

const STEP_TIMEOUT_MS = 90_000;
const MAX_OUTPUT_TOKENS = 8_000;
const AREA_WORD = { security: "security", rls: "database access", performance: "performance", ai_cost: "AI cost", supabase_config: "Supabase settings" } as const;

// Adds up the usage of every step. inputTokens is the TOTAL (cache reads and writes included), like the SDK reports it.
export function sumUsage(usages: LanguageModelUsage[]): AgentUsage {
  const total: AgentUsage = { inputTokens: 0, outputTokens: 0, inputTokenDetails: { noCacheTokens: 0, cacheReadTokens: 0, cacheWriteTokens: 0 } };
  for (const usage of usages) {
    const read = usage.inputTokenDetails.cacheReadTokens ?? 0;
    const written = usage.inputTokenDetails.cacheWriteTokens ?? 0;
    const input = usage.inputTokens ?? 0;
    total.inputTokens += input;
    total.outputTokens += usage.outputTokens ?? 0;
    total.inputTokenDetails.cacheReadTokens += read;
    total.inputTokenDetails.cacheWriteTokens += written;
    total.inputTokenDetails.noCacheTokens += usage.inputTokenDetails.noCacheTokens ?? Math.max(0, input - read - written);
  }
  return total;
}

// Haiku's long-prompt price applies to ONE request, so every step is priced alone and the dollars are added (pricing the summed
// tokens would put a long run in the expensive tier). The summed tokens are for display only.
const dollarsOf = (usages: LanguageModelUsage[], costOf: RunOptions["costOf"]) => Math.round(usages.reduce((sum, usage) => sum + costOf(usage), 0) * 1_000_000) / 1_000_000;

// An error that comes from the provider (including "no API key" and "gave up after retries"): the check could not be done.
const isApiError = (error: unknown) => APICallError.isInstance(error) || RetryError.isInstance(error) || LoadAPIKeyError.isInstance(error);
// "Too busy" or "try later" from the provider (rate limit 429, overloaded 529, a 5xx, a request timeout): trying again later can work.
// A key problem (401/403), a bad request (400) or a refusal can't be fixed by waiting. `retryAfterS` is the provider's own hint, if any.
export function transientFailure(error: unknown): { retryAfterS: number | null } | null {
  const call = RetryError.isInstance(error) ? error.lastError : error;
  if (!APICallError.isInstance(call)) return null;
  const status = call.statusCode;
  const transient = status === 408 || status === 409 || status === 429 || (status !== undefined && status >= 500) || (status === undefined && call.isRetryable);
  if (!transient) return null;
  const hint = Number(call.responseHeaders?.["retry-after"]);
  return { retryAfterS: Number.isFinite(hint) && hint > 0 ? hint : null };
}

const isTimeoutOrAbort = (error: unknown) => error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");

export async function runSpecialist(config: SpecialistConfig, inputs: SpecialistInputs, options: RunOptions): Promise<AgentResult> {
  const started = Date.now();
  const { area, limits } = config;

  const { tools, state } = makeAuditTools({
    orgId: inputs.orgId,
    appId: inputs.appId,
    indexId: inputs.indexId,
    area,
    files: inputs.files,
    chunksByPath: inputs.chunksByPath,
    deps: options.deps,
    limits,
    knownFingerprints: new Set(inputs.ruleFindings.map((finding) => finding.fingerprint)),
  });

  const seen: { usage: LanguageModelUsage; finishReason: string; toolCalls: number }[] = [];
  let failure: unknown = null;
  try {
    await generateText({
      model: options.model,
      telemetry: aiTelemetry({ functionId: `audit.${area}`, kind: "audit", isEval: options.isEval ?? false }),
      // Stable text only (no dates, no ids): the same bytes on every audit, so prompt caching works.
      instructions: `${baseInstructions(limits.stepLimit)}\n\n${config.prompt.text}`,
      messages: [{ role: "user", content: buildFirstMessage(inputs.files, inputs.ruleFindings) }],
      tools,
      stopWhen: [
        hasToolCall("finish"),
        isStepCount(limits.stepLimit),
        ({ steps }) => dollarsOf(steps.map((step) => step.usage), options.costOf) > limits.maxCostUsd,
        () => state.findings.length >= limits.maxFindings,
      ],
      timeout: { totalMs: limits.timeoutMs, stepMs: STEP_TIMEOUT_MS },
      abortSignal: options.abortSignal,
      providerOptions: options.providerOptions,
      maxOutputTokens: MAX_OUTPUT_TOKENS,
      onStepEnd: (step) => {
        seen.push({ usage: step.usage, finishReason: step.finishReason, toolCalls: step.toolCalls.length });
        // The audit keeps one running total across all agents (its $ cap), so it hears about every step as it ends.
        options.onStepCost?.(options.costOf(step.usage));
      },
    });
  } catch (error) {
    // An API error or a timeout becomes a "failed" result below (and is logged). Anything else is a bug in OUR code: it is not
    // dressed up as "the check could not finish", it goes up to the caller.
    if (!isApiError(error) && !isTimeoutOrAbort(error)) throw error;
    failure = error;
  }

  const usage = sumUsage(seen.map((step) => step.usage));
  const costUsd = dollarsOf(seen.map((step) => step.usage), options.costOf);
  const refused = seen.some((step) => step.finishReason === "content-filter");
  const timedOut = failure !== null && isTimeoutOrAbort(failure);
  // Tools that could not reach the search or the database: a run that found nothing because of that is a failure, not "no issues".
  const toolsDown = state.infraErrors > 0 && state.findings.length === 0;
  // An answer that was cut off (length, error, other) or a run that never called a single tool is not "no issues": the agent did not do its job.
  const lastReason = seen.at(-1)?.finishReason;
  const cutOff = lastReason === "length" || lastReason === "error" || lastReason === "other";
  const neverUsedATool = seen.length > 0 && seen.every((step) => step.toolCalls === 0);
  const failed = refused || toolsDown || cutOff || neverUsedATool || (failure !== null && !(timedOut && state.findings.length > 0));

  const result: AgentResult = {
    area,
    status: failed ? "failed" : "succeeded",
    findings: state.findings,
    dropped: state.dropped,
    steps: seen.length,
    usage,
    costUsd,
    promptVersion: config.prompt.version,
    model: options.modelId,
    injectionNoticed: state.finish?.injectionNoticed ?? false,
    summary: state.finish?.summary ?? null,
    ...(failed ? { error: `The ${AREA_WORD[area]} check couldn't finish. Try again in a few minutes.` } : {}),
    // Only when the provider was just busy (and the run was not cut short on purpose): the workflow may wait and try this agent again.
    ...(failed && failure !== null && !timedOut && transientFailure(failure) ? { retryAfterS: transientFailure(failure)?.retryAfterS ?? null } : {}),
  };

  // One line per agent. Numbers and words only: never code, quotes or tool output.
  const http = APICallError.isInstance(failure) && failure.statusCode !== undefined ? ` http=${failure.statusCode}` : "";
  const reason = `${failure instanceof Error ? ` error=${failure.name}${http}` : ""}${refused ? " refused=true" : ""}${state.infraErrors > 0 ? ` tool_errors=${state.infraErrors}` : ""}`;
  console.info(
    `[audit-agent] area=${area} status=${result.status} steps=${result.steps} findings=${result.findings.length} dropped=${result.dropped} ` +
      `tokens_in=${usage.inputTokens} tokens_out=${usage.outputTokens} tokens_cached=${usage.inputTokenDetails.cacheReadTokens} cost=${costUsd} ms=${Date.now() - started}${reason}`,
  );
  return result;
}
