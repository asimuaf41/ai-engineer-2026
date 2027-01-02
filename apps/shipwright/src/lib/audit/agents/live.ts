// The real wiring of an audit agent: the real model, the real prices, the real search and database reads. Server only.
// run-specialist.ts stays free of all this so it can be tested with a scripted model.
import "server-only";
import { auditModelKeyFor, auditModelSetup,type AuditModelKey } from "@/lib/ai/models";
import { readLines, setAgentTrace } from "@/lib/audit/db";
import { searchCode } from "@/lib/code-index/search";
import { traceAgent } from "@/lib/observability/langfuse";
import { runSpecialist } from "./run-specialist";
import type { AgentResult, SpecialistConfig, SpecialistInputs } from "./types";

export type LiveRun = {
  modelKey?: AuditModelKey | undefined;
  // The scan this agent belongs to. Without it (a try script) the run is not grouped into a trace.
  scan?: { scanId: string; attempt: number; isEval: boolean; evalRunId?: string } | undefined;
};

export function runSpecialistLive(config: SpecialistConfig, inputs: SpecialistInputs, abortSignal?: AbortSignal, onStepCost?: (usd: number) => void, live: LiveRun = {}): Promise<AgentResult> {
  const { modelKey = auditModelKeyFor(config.area), scan } = live;
  const run = () =>
    runSpecialist(config, inputs, {
      ...auditModelSetup(modelKey),
      deps: { searchCode, readLines },
      isEval: scan?.isEval ?? false,
      abortSignal,
      onStepCost,
    });
  if (!scan) return run();
  const { orgId, appId } = inputs;
  return traceAgent(
    { ...scan, area: config.area, orgId, appId, modelKey, promptVersion: config.prompt.version },
    (traceId) => setAgentTrace({ orgId, scanId: scan.scanId, agent: config.area, traceId }),
    run,
  );
}
