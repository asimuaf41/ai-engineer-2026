// The real wiring of an audit agent: the real model, the real prices, the real search and database reads. Server only.
// run-specialist.ts stays free of all this so it can be tested with a scripted model.
import "server-only";
import { AUDIT_MODEL, auditModel, auditProviderOptions, costOf } from "@/lib/ai/models";
import { readLines } from "@/lib/audit/db";
import { searchCode } from "@/lib/code-index/search";
import { runSpecialist } from "./run-specialist";
import type { AgentResult, SpecialistConfig, SpecialistInputs } from "./types";

export function runSpecialistLive(config: SpecialistConfig, inputs: SpecialistInputs, abortSignal?: AbortSignal, onStepCost?: (usd: number) => void): Promise<AgentResult> {
  return runSpecialist(config, inputs, {
    model: auditModel(),
    modelId: AUDIT_MODEL.id,
    providerOptions: auditProviderOptions(),
    costOf,
    deps: { searchCode, readLines },
    abortSignal,
    onStepCost,
  });
}
