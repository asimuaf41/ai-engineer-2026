// Runs one audit (Day 16): the real wiring around run-audit-core.ts. Server only.
// The scan must already exist (startAudit calls startScan first, and runs this after the response is sent).
// It never throws for a problem inside the audit: whatever goes wrong, the scan is closed as "failed" with a plain message.
import "server-only";
import { isAuditAIConfigured } from "@/env";
import { AUDIT_MODEL } from "@/lib/ai/models";
import { recordAudit } from "@/lib/audit";
import { runSpecialistLive } from "@/lib/audit/agents/live";
import { SPECIALISTS } from "@/lib/audit/agents/specialists";
import { finishScan, loadAuditInputs, loadLiveApp, recordAuditUsage, saveFindings, setLiveDetails, updateAgentRun } from "@/lib/audit/db";
import { runAuditCore, type AuditDeps, type AuditInput, type AuditOutcome } from "@/lib/audit/run-audit-core";
import { runRules } from "@/lib/audit/rules";
import { proveFindings } from "@/lib/live/prove";

export type { AuditInput, AuditOutcome };

export async function runAudit(input: AuditInput): Promise<AuditOutcome> {
  const { orgId, appId, scanId, indexId } = input;
  try {
    return await runAuditCore(input, buildDeps(input));
  } catch (error) {
    // Building the real dependencies failed (a bug or a missing setting). The scan must not stay "running": close it, then report.
    console.error(`[audit] scan=${scanId} could not start: ${error instanceof Error ? error.name : "unknown"}`);
    const message = "The audit stopped unexpectedly. Please run it again.";
    let score = 0;
    try {
      score = await finishScan({ orgId, scanId, status: "failed", error: message });
    } catch (finishError) {
      console.error(`[audit] scan=${scanId} could not be closed: ${finishError instanceof Error ? finishError.name : "unknown"}`);
    }
    return { status: "failed", score, findings: [], costUsd: 0, ms: 0, agents: [], skipped: [], error: message };
  }
}

function buildDeps(input: AuditInput): AuditDeps {
  const { orgId, appId, scanId, indexId } = input;
  const deps: AuditDeps = {
    aiConfigured: isAuditAIConfigured(),
    modelId: AUDIT_MODEL.id,
    specialists: SPECIALISTS,
    loadInputs: () => loadAuditInputs({ orgId, appId, indexId }),
    runRules,
    saveFindings: (findings) => saveFindings({ orgId, appId, scanId, findings }),
    updateAgentRun: (agent, patch) => updateAgentRun({ orgId, scanId, agent, patch }),
    runAgent: (config, inputs, signal, onStepCost) => runSpecialistLive(config, inputs, signal, onStepCost),
    recordUsage: (row) => recordAuditUsage({ orgId, appId, scanId, ...row }),
    recordAudit: (action, metadata) => recordAudit({ orgId, actorId: null, action, metadata: { scan_id: scanId, app_id: appId, ...metadata } }),
    finishScan: (status, error) => finishScan({ orgId, scanId, status, ...(error ? { error } : {}) }),
    // Only when the founder switched live checks on. Off: the scan keeps its default live status, "skipped".
    runLive: async (timeMs) => {
      const app = await loadLiveApp({ orgId, appId });
      if (!app?.liveChecksEnabled) return;
      if (timeMs <= 0) return setLiveDetails({ orgId, scanId, status: "failed", message: "The audit had no time left for live checks. Run it again.", ms: 0 });
      await proveFindings({ orgId, appId, scanId, timeMs });
    },
    liveFailed: (ms) => setLiveDetails({ orgId, scanId, status: "failed", message: "Live checks didn't finish this time. Your code results are complete.", ms }),
    now: () => Date.now(),
  };
  return deps;
}
