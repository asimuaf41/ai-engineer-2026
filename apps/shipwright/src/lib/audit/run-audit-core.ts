// The audit itself (Day 16): one READY code index in, one finished scan out. Every outside thing (database, Claude, the clock) is passed
// in as `deps`, so the plain Node test runner can run the whole sequence with fakes. run-audit.ts wires the real ones.
//
// Order of writes (the order matters: whatever is saved early survives a crash):
//   1. read the code index, run the rules                       (nothing written)
//   2. save the rule findings                                   <- from here on they are safe in the database
//   3. agents, four at a time: agent_runs "running" -> "succeeded" / "failed" / "skipped"
//   4. usage_events (one row per agent that ran): the money is on the bill even if saving the findings fails next
//   5. merge, then save the agent findings
//   6. the live checks (Day 17): prove what we can against the running app, in at most 60 s. They can never fail the audit
//   7. finish_scan -> score, then the audit_log line
// A scan is never left "running": any error on the way ends in finish_scan("failed", plain message).
import type { AgentResult, SpecialistConfig, SpecialistInputs } from "./agents/types.ts";
import type { Area } from "./catalog.ts";
import type { AgentRunPatch, AuditInputs } from "./db.ts";
import { AUDIT_ABORT_MS, AUDIT_BUDGET_USD, AUDIT_CONCURRENCY, AUDIT_LIVE_END_MS, LIVE_GRACE_MS, LIVE_STEP_MS, mergeFindings, runPool } from "./merge.ts";
import type { Finding } from "./schema.ts";

export type AuditInput = { orgId: string; appId: string; scanId: string; indexId: string; areas: Area[] };

export type AuditDeps = {
  aiConfigured: boolean;
  modelId: string;
  // Only when the agents don't all run on the same model (the eval): what agent_runs records for one of them.
  modelIdFor?: (area: Area) => string;
  specialists: Record<Area, SpecialistConfig>;
  loadInputs(): Promise<AuditInputs>;
  runRules(inputs: AuditInputs): Finding[];
  saveFindings(findings: Finding[]): Promise<number>;
  updateAgentRun(agent: Area, patch: AgentRunPatch): Promise<void>;
  // onStepCost: called with the dollars of every model step as it ends, so the audit can stop everything when the total passes its cap.
  runAgent(config: SpecialistConfig, inputs: SpecialistInputs, signal: AbortSignal, onStepCost: (usd: number) => void): Promise<AgentResult>;
  recordUsage(row: { agent: Area; promptVersion: string; tokens: number; costUsd: number }): Promise<void>;
  recordAudit(action: "audit.finished", metadata: Record<string, number | string>): Promise<void>;
  finishScan(status: "succeeded" | "failed", error?: string): Promise<number>;
  // Live checks. Does nothing when they are switched off for the app. timeMs is how long it may take (can be 0 or less).
  runLive(timeMs: number): Promise<void>;
  liveFailed(ms: number): Promise<void>; // records live status "failed" after runLive threw
  now(): number;
};

export type AuditOptions = { abortAfterMs?: number; budgetUsd?: number; concurrency?: number; liveGraceMs?: number };

export type AuditOutcome = {
  status: "succeeded" | "failed";
  score: number;
  findings: Finding[]; // everything kept after the merge, worst first
  costUsd: number;
  ms: number;
  agents: AgentResult[]; // the agents that ran (a skipped agent has no result; see `skipped`)
  skipped: Area[];
  error?: string; // plain English, only when status is "failed"
};

const AREA_WORD: Record<Area, string> = { security: "security", rls: "database access", performance: "performance", ai_cost: "AI cost", supabase_config: "Supabase settings" };
const NO_AI = "AI review isn't switched on yet, so only the rule checks ran.";
const OUT_OF_BUDGET = "The audit reached its cost limit before this check could start.";
const OUT_OF_TIME = "The audit ran out of time before this check could start.";
const NO_AGENT_RAN = "The audit ran out of time or budget before any AI check could run. The rule checks ran, but please run the audit again.";
const NO_AGENT_WORKED = "None of the AI checks could finish. The rule checks ran, but please run the audit again.";

type Phase = "load" | "rules" | "save_rules" | "agents" | "save_agents" | "finish";
// What the person reads when the whole audit fails (the scan's `error` column). Never a stack trace, never code.
const FAILURE_TEXT: Record<Phase, string> = {
  load: "We couldn't read your code index. Please run the audit again.",
  rules: "The rule checks couldn't finish. Please run the audit again.",
  save_rules: "We couldn't save the results. Please run the audit again.",
  agents: "The audit stopped unexpectedly. Please run it again.",
  save_agents: "We couldn't save the results. Please run the audit again.",
  finish: "The audit stopped unexpectedly. Please run it again.",
};

// Waits for `work`, but not longer than `ms`: then it throws, so a hanging request can't keep the scan from being closed.
export async function within<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(Object.assign(new Error("Took too long"), { name: "TimeoutError" })), ms);
  });
  try {
    return await Promise.race([work, late]);
  } finally {
    clearTimeout(timer);
  }
}

// Only a short, safe description of an error goes to the logs: its name and database code, never its message (that can carry code).
const describe = (error: unknown) => `${error instanceof Error ? error.name : "unknown"} code=${(error as { code?: unknown } | null)?.code ?? "none"}`;
const sum = (numbers: number[]) => Math.round(numbers.reduce((total, n) => total + n, 0) * 1_000_000) / 1_000_000;

export async function runAuditCore(input: AuditInput, deps: AuditDeps, options: AuditOptions = {}): Promise<AuditOutcome> {
  const started = deps.now();
  const budget = options.budgetUsd ?? AUDIT_BUDGET_USD;
  const agents: AgentResult[] = [];
  const skipped: Area[] = [];
  let phase: Phase = "load";
  let finished = false;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.abortAfterMs ?? AUDIT_ABORT_MS);

  // A write that must not stop the audit when it fails (the status of one agent): try again once, then log it with a code and go on.
  async function note(operation: string, work: () => Promise<unknown>, attempts = 1): Promise<void> {
    for (let attempt = 1; attempt <= attempts; attempt += 1) {
      try {
        await work();
        return;
      } catch (error) {
        console.warn(`[audit] ${operation} failed (try ${attempt} of ${attempts}): ${describe(error)} scan=${input.scanId}`);
      }
    }
  }

  try {
    const inputs = await deps.loadInputs();
    phase = "rules";
    const ruleFindings = deps.runRules(inputs);
    phase = "save_rules";
    await deps.saveFindings(ruleFindings);

    phase = "agents";
    const specialistInputs: SpecialistInputs = { orgId: input.orgId, appId: input.appId, indexId: input.indexId, files: inputs.files, chunksByPath: inputs.chunksByPath, ruleFindings };
    // Dollars spent by ALL agents so far, counted step by step as they end. Past the cap, everything running is told to stop and nothing new starts.
    let spent = 0;
    const onStepCost = (usd: number) => {
      spent += usd;
      if (spent > budget) controller.abort();
    };

    async function skip(area: Area, reason: string): Promise<void> {
      skipped.push(area);
      await note(`skip ${area}`, () => deps.updateAgentRun(area, { status: "skipped", error: reason }));
    }

    async function runOne(area: Area): Promise<void> {
      const config = deps.specialists[area];
      if (!deps.aiConfigured) return skip(area, NO_AI);
      if (spent > budget) return skip(area, OUT_OF_BUDGET); // before the time check: the cap is also what aborts the controller
      if (controller.signal.aborted) return skip(area, OUT_OF_TIME);

      let result: AgentResult | null = null;
      let failure: string | null = null;
      try {
        await deps.updateAgentRun(area, { status: "running", startedAt: new Date(deps.now()), model: deps.modelIdFor?.(area) ?? deps.modelId, promptVersion: config.prompt.version });
        result = await deps.runAgent(config, specialistInputs, controller.signal, onStepCost);
      } catch (error) {
        // One agent breaking (a bug, the database) must not stop the others.
        console.warn(`[audit] agent ${area} threw: ${describe(error)} scan=${input.scanId}`);
        failure = `The ${AREA_WORD[area]} check stopped before it finished. Try again in a few minutes.`;
      }

      if (result) {
        const done = result;
        agents.push(done);
        // Twice: a row left on "running" would make the page say "Reading your code" for an audit that has finished.
        await note(
          `finish ${area}`,
          () =>
            deps.updateAgentRun(area, {
              status: done.status,
              steps: done.steps,
              inputTokens: done.usage.inputTokens,
              outputTokens: done.usage.outputTokens,
              cachedTokens: done.usage.inputTokenDetails.cacheReadTokens,
              costUsd: done.costUsd,
              findingsCount: done.findings.length,
              droppedCount: done.dropped,
              finishedAt: new Date(deps.now()),
              ...(done.error ? { error: done.error } : {}),
            }),
          2,
        );
      } else {
        await note(`finish ${area}`, () => deps.updateAgentRun(area, { status: "failed", error: failure ?? "", finishedAt: new Date(deps.now()) }), 2);
      }
    }

    await runPool(
      input.areas.map((area) => () => runOne(area)),
      options.concurrency ?? AUDIT_CONCURRENCY,
    );

    // Money spent is recorded for every agent that got to call the model, BEFORE the agent findings are saved: if saving fails the
    // audit is marked failed, but what the model cost is still on the bill. A failure to record is logged and does not fail the audit
    // (the cost is also on agent_runs).
    for (const agent of agents) {
      const tokens = agent.usage.inputTokens + agent.usage.outputTokens;
      if (tokens === 0 && agent.costUsd === 0) continue;
      await note(`usage ${agent.area}`, () => deps.recordUsage({ agent: agent.area, promptVersion: agent.promptVersion, tokens, costUsd: agent.costUsd }));
    }

    phase = "save_agents";
    const merged = mergeFindings(
      ruleFindings,
      agents.flatMap((agent) => agent.findings),
    );
    await deps.saveFindings(merged.agentFindings);

    // Everything is saved and the scan is still running, which is what live proof needs. Whatever happens here, the audit goes on.
    const liveStarted = deps.now();
    try {
      const liveMs = Math.min(LIVE_STEP_MS, AUDIT_LIVE_END_MS - (liveStarted - started));
      await within(deps.runLive(liveMs), Math.max(0, liveMs) + (options.liveGraceMs ?? LIVE_GRACE_MS));
    } catch (error) {
      console.warn(`[audit] live checks failed: ${describe(error)} scan=${input.scanId}`);
      await note("live status", () => deps.liveFailed(deps.now() - liveStarted), 2);
    }

    phase = "finish";
    // With AI switched on, an audit where not one agent finished is not a good scan: a score here would read as "no issues".
    // (With AI off, rules only is the intended $0 mode and the scan succeeds.) The rule findings are saved either way.
    const noAgentWorked = deps.aiConfigured && !agents.some((agent) => agent.status === "succeeded");
    const status = noAgentWorked ? "failed" : "succeeded";
    const failureText = agents.length === 0 ? NO_AGENT_RAN : NO_AGENT_WORKED;
    const score = await deps.finishScan(status, noAgentWorked ? failureText : undefined);
    finished = true;
    const costUsd = sum(agents.map((agent) => agent.costUsd));
    const counts = Object.fromEntries(input.areas.map((area) => [`${area}_findings`, merged.findings.filter((finding) => finding.area === area).length]));
    await note("audit log", () => deps.recordAudit("audit.finished", { status, score, findings: merged.findings.length, ...counts, agents_run: agents.length, agents_skipped: skipped.length, cost_usd: costUsd }));

    const outcome: AuditOutcome = { status, score, findings: merged.findings, costUsd, ms: deps.now() - started, agents, skipped, ...(noAgentWorked ? { error: failureText } : {}) };
    console.info(`[audit] scan=${input.scanId} status=${status} score=${score} findings=${merged.findings.length} cost=${costUsd} ms=${outcome.ms}`);
    return outcome;
  } catch (error) {
    console.warn(`[audit] scan=${input.scanId} failed in ${phase}: ${describe(error)}`);
    const message = FAILURE_TEXT[phase];
    let score = 0;
    if (!finished) {
      try {
        score = await deps.finishScan("failed", message);
      } catch (finishError) {
        // The database is not answering. The scan stays "running" until the 30-minute clean-up in start_scan marks it failed.
        console.error(`[audit] scan=${input.scanId} could not be closed: ${describe(finishError)}`);
      }
    }
    return { status: "failed", score, findings: [], costUsd: sum(agents.map((agent) => agent.costUsd)), ms: deps.now() - started, agents, skipped, error: message };
  } finally {
    clearTimeout(timer);
  }
}
