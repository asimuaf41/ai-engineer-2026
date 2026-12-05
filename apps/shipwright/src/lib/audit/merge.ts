// Small pure helpers for runAudit (Day 16): the numbers that limit an audit, how findings from rules and agents are merged,
// and a tiny pool that runs jobs a few at a time. No I/O, so the plain Node test runner can load it.
import type { Finding } from "./schema.ts";

export const AUDIT_CONCURRENCY = 4; // agents running at the same moment
export const AUDIT_BUDGET_USD = 2.5; // no new agent starts once the audit has cost more than this
// The page may run for 300 s. The AI reviewers stop at 220 s, the live checks (Day 17) get up to 60 s after that, and everything
// before the last step ends by 280 s, which keeps 20 s to finish the scan.
export const AUDIT_ABORT_MS = 220_000;
export const LIVE_STEP_MS = 60_000;
export const AUDIT_LIVE_END_MS = 280_000;
export const LIVE_GRACE_MS = 5_000; // the live step limits itself; past this extra wait the audit stops waiting for it

const SEVERITY_RANK: Record<Finding["severity"], number> = { critical: 4, high: 3, medium: 2, low: 1 };
const CONFIDENCE_RANK: Record<Finding["confidence"], number> = { high: 3, medium: 2, low: 1 };

// The finding to keep out of two that describe the same problem: the more severe one, then the more certain one.
// On a full tie the FIRST argument stays (callers pass the rule finding first).
function betterOf(first: Finding, second: Finding): Finding {
  if (SEVERITY_RANK[second.severity] !== SEVERITY_RANK[first.severity]) return SEVERITY_RANK[second.severity] > SEVERITY_RANK[first.severity] ? second : first;
  if (CONFIDENCE_RANK[second.confidence] !== CONFIDENCE_RANK[first.confidence]) return CONFIDENCE_RANK[second.confidence] > CONFIDENCE_RANK[first.confidence] ? second : first;
  return first;
}

// Same order everywhere (the dashboard, the tests): worst first, then area, file and line.
function bySeverityThenPlace(a: Finding, b: Finding): number {
  return SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity] || a.area.localeCompare(b.area) || a.file_path.localeCompare(b.file_path) || a.line - b.line || a.rule_id.localeCompare(b.rule_id);
}

export type MergeResult = {
  findings: Finding[]; // everything that is kept, rules and agents, worst first
  agentFindings: Finding[]; // the part of `findings` that came from agents (the rule findings are saved earlier)
  droppedAgentFindings: number; // agent findings thrown away as duplicates of a rule finding or of another agent finding
};

// Merge what the rules found with what the agents found:
//  1. A rule is exact and repeatable, so when an agent reports the same rule id on the same file as a rule did, the agent's one is dropped.
//  2. Two findings with the same fingerprint are one problem: keep the more severe, then the more certain one.
export function mergeFindings(ruleFindings: Finding[], agentFindings: Finding[]): MergeResult {
  const ruleKeys = new Set(ruleFindings.map((finding) => `${finding.rule_id}\u0000${finding.file_path}`));
  let dropped = 0;

  const kept = new Map<string, Finding>();
  for (const finding of ruleFindings) {
    const earlier = kept.get(finding.fingerprint);
    kept.set(finding.fingerprint, earlier ? betterOf(earlier, finding) : finding);
  }
  for (const finding of agentFindings) {
    if (ruleKeys.has(`${finding.rule_id}\u0000${finding.file_path}`)) {
      dropped += 1;
      continue;
    }
    const earlier = kept.get(finding.fingerprint);
    if (earlier) dropped += 1;
    kept.set(finding.fingerprint, earlier ? betterOf(earlier, finding) : finding);
  }

  const findings = [...kept.values()].sort(bySeverityThenPlace);
  return { findings, agentFindings: findings.filter((finding) => finding.detector === "agent"), droppedAgentFindings: dropped };
}

// Runs the jobs with at most `limit` at the same time. Always finishes every job and never throws: each result says whether its job
// worked, in the same order as `jobs`. (A job that throws must not stop the other agents.)
export async function runPool<T>(jobs: (() => Promise<T>)[], limit: number): Promise<PromiseSettledResult<T>[]> {
  const results = new Array<PromiseSettledResult<T>>(jobs.length);
  let next = 0;
  async function worker(): Promise<void> {
    while (next < jobs.length) {
      const index = next;
      next += 1;
      const job = jobs[index];
      if (!job) continue;
      try {
        results[index] = { status: "fulfilled", value: await job() };
      } catch (reason) {
        results[index] = { status: "rejected", reason };
      }
    }
  }
  await Promise.all(Array.from({ length: Math.max(1, Math.min(limit, jobs.length)) }, worker));
  return results;
}
