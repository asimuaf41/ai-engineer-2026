// runFixAgent: ONE finding in, a checked patch or a plain "no" out. Pure (the model, the prices and the repo are passed in), so
// tests drive it with a scripted model. The real wiring is in live.ts. It saves nothing: the caller does.
//
// How a run ends:
//   fixed    a proposal passed every check (also when a step, money or time limit came right after it: the patch is already checked)
//   gave_up  the model said it can't do this safely
//   failed   our checks refused all 3 proposals, or the run could not finish (limit, time, API error, refusal)
import { APICallError, LoadAPIKeyError, RetryError, generateText, isStepCount, type LanguageModel, type LanguageModelUsage, type generateText as GenerateText } from "ai";
import { withTraceName } from "../../observability/flush.ts";
import { aiTelemetry } from "../../observability/telemetry.ts";
import { sumUsage } from "../../audit/agents/run-specialist.ts";
import { FIX_PROMPT, buildFirstFixMessage, type FixAgentFinding } from "./prompt.ts";
import { MAX_PROPOSALS, makeFixTools, type AcceptedFix, type FixRepo } from "./tools.ts";

export const FIX_LIMITS = { stepLimit: 12, maxCostUsd: 0.4, timeoutMs: 120_000 } as const;
export type FixLimits = { stepLimit: number; maxCostUsd: number; timeoutMs: number };

const STEP_TIMEOUT_MS = 90_000;
const MAX_OUTPUT_TOKENS = 8_000;

export const COULD_NOT_FINISH = "The AI couldn't finish this fix. Try again or ask an expert.";
const REFUSED_PREFIX = "Our safety checks refused every fix the AI tried. The last problem: ";
const GAVE_UP_PREFIX = "The AI could not fix this safely: ";
const MAX_MESSAGE = 500; // the database checks this too

export type FixRunUsage = { model: string; promptVersion: string; inputTokens: number; outputTokens: number; costUsd: number };

export type FixAgentResult = FixRunUsage & { steps: number } & ({ status: "fixed"; fix: AcceptedFix } | { status: "gave_up" | "failed"; message: string });

export type FixAgentOptions = {
  model: LanguageModel;
  modelId: string;
  providerOptions?: Parameters<typeof GenerateText>[0]["providerOptions"];
  costOf: (usage: LanguageModelUsage) => number;
  repo: FixRepo;
  resolves: readonly string[]; // the finding's fingerprint: a rule that can run again must no longer report it
  limits?: Partial<FixLimits>;
  abortSignal?: AbortSignal;
};

// Priced per step (Haiku's long-prompt price applies to one request, not to the sum).
const dollarsOf = (usages: LanguageModelUsage[], costOf: FixAgentOptions["costOf"]) => Math.round(usages.reduce((sum, usage) => sum + costOf(usage), 0) * 1_000_000) / 1_000_000;
const isApiError = (error: unknown) => APICallError.isInstance(error) || RetryError.isInstance(error) || LoadAPIKeyError.isInstance(error);
const isTimeoutOrAbort = (error: unknown) => error instanceof Error && (error.name === "TimeoutError" || error.name === "AbortError");

export async function runFixAgent(finding: FixAgentFinding, options: FixAgentOptions): Promise<FixAgentResult> {
  const started = Date.now();
  const limits = { ...FIX_LIMITS, ...options.limits };
  const { tools, state } = makeFixTools({ repo: options.repo, resolves: options.resolves });
  const migrationPaths = options.repo.rules.files.filter((file) => file.kind === "migration").map((file) => file.path);

  const seen: { usage: LanguageModelUsage; finishReason: string }[] = [];
  let failure: unknown = null;
  try {
    await withTraceName("fix.agent", () =>
      generateText({
        model: options.model,
        telemetry: aiTelemetry({ functionId: "fix.agent", kind: "fix" }),
        instructions: FIX_PROMPT.text, // stable bytes, so prompt caching works
        messages: [{ role: "user", content: buildFirstFixMessage(finding, migrationPaths) }],
        tools, // no toolChoice: the model decides
        stopWhen: [
          () => state.finished || state.gaveUp !== null,
          () => state.proposals >= MAX_PROPOSALS && !state.accepted,
          isStepCount(limits.stepLimit),
          ({ steps }) => dollarsOf(steps.map((step) => step.usage), options.costOf) >= limits.maxCostUsd,
        ],
        timeout: { totalMs: limits.timeoutMs, stepMs: STEP_TIMEOUT_MS },
        abortSignal: options.abortSignal,
        providerOptions: options.providerOptions,
        maxOutputTokens: MAX_OUTPUT_TOKENS,
        onStepEnd: (step) => {
          seen.push({ usage: step.usage, finishReason: step.finishReason });
        },
      }),
    );
  } catch (error) {
    // Every error becomes a result below, so what the run already cost is never lost. A bug in our code is logged as one.
    if (!isApiError(error) && !isTimeoutOrAbort(error)) console.warn(`[fix-agent] unexpected error: ${error instanceof Error ? error.name : "unknown"}`);
    failure = error;
  }

  const usage = sumUsage(seen.map((step) => step.usage));
  const run: FixRunUsage & { steps: number } = {
    model: options.modelId,
    promptVersion: FIX_PROMPT.version,
    inputTokens: usage.inputTokens,
    outputTokens: usage.outputTokens,
    costUsd: dollarsOf(seen.map((step) => step.usage), options.costOf),
    steps: seen.length,
  };
  const refusedByModel = seen.some((step) => step.finishReason === "content-filter");

  let result: FixAgentResult;
  if (state.gaveUp !== null) result = { ...run, status: "gave_up", message: `${GAVE_UP_PREFIX}${state.gaveUp}`.slice(0, MAX_MESSAGE) };
  else if (state.accepted && !refusedByModel) result = { ...run, status: "fixed", fix: state.accepted };
  else if (state.refused >= MAX_PROPOSALS) result = { ...run, status: "failed", message: `${REFUSED_PREFIX}${state.lastReason ?? "unknown."}`.slice(0, MAX_MESSAGE) };
  else result = { ...run, status: "failed", message: COULD_NOT_FINISH };

  // One line per run. Numbers and words only: never code, the note or tool output.
  const http = APICallError.isInstance(failure) && failure.statusCode !== undefined ? ` http=${failure.statusCode}` : "";
  const reason = `${failure instanceof Error ? ` error=${failure.name}${http}` : ""}${refusedByModel ? " refused=true" : ""}${state.infraErrors > 0 ? ` tool_errors=${state.infraErrors}` : ""}`;
  console.info(
    `[fix-agent] rule=${finding.ruleId} status=${result.status} steps=${run.steps} files=${state.filesRead} proposals=${state.proposals} refused=${state.refused} ` +
      `tokens_in=${usage.inputTokens} tokens_out=${usage.outputTokens} tokens_cached=${usage.inputTokenDetails.cacheReadTokens} cost=${run.costUsd} ms=${Date.now() - started}${reason}`,
  );
  return result;
}
