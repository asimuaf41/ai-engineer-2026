// What the audit page shows, read as the signed-in person (the database rules decide what they may see). The code itself is never
// read here: only the scan, the agents' status, and the findings with the short quote saved as their evidence.
import type { createClient } from "@/lib/supabase/server";
import { canStartFix, isLiveFix, patchCovers, sharesOnePatch } from "../fix/plan";
import type { FixMethod, FixStatus } from "../fix/types";
import { hasLiveCheck } from "../live/checks";
import { toScanStatus, toStepStatus, type RunSnapshot } from "../runs/progress";
import { AREAS } from "./catalog";
import { canRunAgain, isStopped } from "./stale";
import { SEVERITIES, quoteFromEvidence, stripInvisible, type AgentStatus, type AuditFindingRow, type Confidence, type Detector, type FindingStatus, type FixSummary, type LiveCheckResult, type LiveStatus } from "./view-model";

type Db = Awaited<ReturnType<typeof createClient>>;

export type AuditAgentRow = { agent: (typeof AREAS)[number]; status: AgentStatus; findingsCount: number; error: string | null };

export type AuditScanInfo = {
  id: string;
  status: "queued" | "running" | "succeeded" | "failed" | "canceled";
  stopped: boolean; // no sign of life for 20 minutes: the audit was lost
  canRunAgain: boolean; // the database would accept a new audit now (it clears a lost one after 20 quiet minutes)
  score: number | null;
  error: string | null;
  commitSha: string | null;
  startedAt: string | null;
  finishedAt: string | null;
  liveStatus: LiveStatus;
  liveMessage: string | null;
};

export type AuditPageData = {
  slug: string;
  appId: string;
  repoFullName: string;
  canManage: boolean;
  hasReadyIndex: boolean;
  liveEnabled: boolean; // the founder's live checks switch
  scan: AuditScanInfo | null;
  progress: RunSnapshot | null; // the live step list, only while the audit is queued or running (the browser keeps it fresh from there)
  agents: AuditAgentRow[]; // in the fixed order of AREAS
  findings: AuditFindingRow[]; // open, proven, fixing and dismissed (the page splits them)
  findingsTruncated: boolean; // there were more than MAX_FINDINGS: only the first ones are shown
};

const SCAN_STATUSES = ["queued", "running", "succeeded", "failed", "canceled"] as const;
const AGENT_STATUSES = ["queued", "running", "succeeded", "failed", "skipped"] as const;
const FINDING_STATUSES = ["open", "proven", "fixing", "dismissed"] as const;
const CONFIDENCES = ["high", "medium", "low"] as const;
const LIVE_STATUSES = ["skipped", "ran", "failed"] as const;
const RESULTS = ["proven", "not_reproduced", "inconclusive"] as const;
const MAX_FINDINGS = 300;

const pick = <T extends string>(list: readonly T[], value: string, fallback: T): T => list.find((item) => item === value) ?? fallback;

export async function loadAuditPage(args: { db: Db; slug: string; orgId: string; appId: string; repoFullName: string; canManage: boolean; hasReadyIndex: boolean; liveEnabled: boolean; now?: Date }): Promise<AuditPageData> {
  const { db, orgId, appId } = args;
  const scanResult = await db
    .from("scans")
    .select("id, status, score, error, commit_sha, created_at, started_at, heartbeat_at, finished_at, live_status, live_message")
    .eq("org_id", orgId)
    .eq("app_id", appId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (scanResult.error) throw new Error(`Could not read the audit (code ${scanResult.error.code}).`);

  // The evidence rides along in the same request (the code quote and one row per live check), so no long list of ids goes in an address.
  const findingsResult = await db
    .from("findings")
    .select("id, rule_id, symbol, area, severity, title, summary, fix_hint, confidence, detector, status, file_path, line, end_line, evidence(kind, data, check_id, result, summary, captured_at)")
    .eq("org_id", orgId)
    .eq("app_id", appId)
    .in("status", [...FINDING_STATUSES])
    // Alphabetical puts "critical" and "high" before "low" and "medium": if there are too many, the serious ones are kept.
    .order("severity", { ascending: true })
    .order("id", { ascending: true })
    .limit(MAX_FINDINGS);
  if (findingsResult.error) throw new Error(`Could not read the findings (code ${findingsResult.error.code}).`);

  // The newest fixes of this app. Only the columns members may read (cost, tokens and the model stay on the server).
  const fixesResult = await db
    .from("fix_prs")
    .select("id, finding_id, status, method, error, created_at, diff, findings!inner(rule_id)")
    .eq("org_id", orgId)
    .eq("app_id", appId)
    .order("created_at", { ascending: false })
    .limit(MAX_FINDINGS);
  if (fixesResult.error) throw new Error(`Could not read the fixes (code ${fixesResult.error.code}).`);
  const clock = (args.now ?? new Date()).getTime();
  const newestByFinding = new Map<string, FixSummary>();
  const shared: { ruleId: string; diff: string | null; fix: FixSummary }[] = []; // live fixes that may cover other findings too (the index fix)
  for (const row of fixesResult.data) {
    const fix: FixSummary = { id: row.id, status: row.status as FixStatus, method: row.method as FixMethod, live: isLiveFix({ status: row.status, createdAt: row.created_at }, clock), error: row.error };
    if (!newestByFinding.has(row.finding_id)) newestByFinding.set(row.finding_id, fix);
    const rule = row.findings.rule_id;
    if (fix.live && sharesOnePatch(rule)) shared.push({ ruleId: rule, diff: row.diff, fix });
  }

  const scanRow = scanResult.data;
  // The last sign of life of the scan (the workflow refreshes the heartbeat at every step).
  const lastSeen = scanRow ? (scanRow.heartbeat_at ?? scanRow.started_at ?? scanRow.created_at) : "";
  let agents: AuditAgentRow[] = [];
  if (scanRow) {
    // Only the columns members may read (the others hold tokens, cost and model names).
    const runs = await db.from("agent_runs").select("agent, status, findings_count, error, started_at, finished_at").eq("org_id", orgId).eq("scan_id", scanRow.id);
    if (runs.error) throw new Error(`Could not read the agents (code ${runs.error.code}).`);
    agents = AREAS.flatMap((area) => {
      const row = runs.data.find((run) => run.agent === area);
      return row ? [{ agent: area, status: pick(AGENT_STATUSES, row.status, "failed"), findingsCount: row.findings_count, error: row.error }] : [];
    });
  }

  // The first picture of the live card, read here so the page is right on the first paint and after a reload.
  let progress: RunSnapshot | null = null;
  if (scanRow && (scanRow.status === "queued" || scanRow.status === "running")) {
    const steps = await db.from("run_steps").select("step, label, position, status, detail, attempt").eq("org_id", orgId).eq("scan_id", scanRow.id).order("position", { ascending: true });
    if (steps.error) throw new Error(`Could not read the steps (code ${steps.error.code}).`);
    progress = {
      scan: { status: toScanStatus(scanRow.status), startedAt: scanRow.started_at, finishedAt: scanRow.finished_at },
      steps: steps.data.map((step) => ({ step: step.step, label: step.label, position: step.position, status: toStepStatus(step.status), detail: step.detail, attempt: step.attempt })),
    };
  }

  const findings: AuditFindingRow[] = findingsResult.data.flatMap((row) => {
    const area = AREAS.find((candidate) => candidate === row.area);
    if (!area) return [];
    const staticEvidence = row.evidence.find((item) => item.kind === "static");
    const status = pick<FindingStatus>(FINDING_STATUSES, row.status, "open");
    const liveChecks = row.evidence
      .flatMap((item) => {
        const result = RESULTS.find((value) => value === item.result);
        return item.check_id && result ? [{ checkId: item.check_id, result: result satisfies LiveCheckResult, summary: stripInvisible(item.summary), checkedAt: item.captured_at }] : [];
      })
      .sort((a, b) => b.checkedAt.localeCompare(a.checkedAt));
    return [
      {
        id: row.id,
        ruleId: row.rule_id,
        area,
        severity: pick(SEVERITIES, row.severity, "low"),
        title: stripInvisible(row.title),
        summary: stripInvisible(row.summary),
        fixHint: stripInvisible(row.fix_hint),
        confidence: pick<Confidence>(CONFIDENCES, row.confidence, "medium"),
        detector: pick<Detector>(["rule", "agent", "live"], row.detector, "agent"),
        status,
        filePath: row.file_path === null ? null : stripInvisible(row.file_path),
        line: row.line,
        endLine: row.end_line,
        quote: staticEvidence ? quoteFromEvidence(staticEvidence.data) : null,
        liveChecks,
        canRecheck: hasLiveCheck(row.rule_id, row.symbol) && (status === "open" || status === "proven"),
        fix: (canStartFix(status) ? shared.find((item) => item.ruleId === row.rule_id && patchCovers(row.symbol, item.diff))?.fix : undefined) ?? newestByFinding.get(row.id) ?? null,
      },
    ];
  });

  const now = args.now ?? new Date();
  return {
    slug: args.slug,
    appId,
    repoFullName: args.repoFullName,
    canManage: args.canManage,
    hasReadyIndex: args.hasReadyIndex,
    liveEnabled: args.liveEnabled,
    scan: scanRow
      ? {
          id: scanRow.id,
          status: pick(SCAN_STATUSES, scanRow.status, "failed"),
          stopped: isStopped(scanRow.status, lastSeen, now),
          canRunAgain: canRunAgain(scanRow.status, lastSeen, now),
          score: scanRow.score,
          error: scanRow.error,
          commitSha: scanRow.commit_sha,
          startedAt: scanRow.started_at,
          finishedAt: scanRow.finished_at,
          liveStatus: pick(LIVE_STATUSES, scanRow.live_status, "skipped"),
          liveMessage: scanRow.live_message === null ? null : stripInvisible(scanRow.live_message),
        }
      : null,
    progress,
    agents,
    findings,
    findingsTruncated: findingsResult.data.length >= MAX_FINDINGS,
  };
}
