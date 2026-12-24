// The thinking behind the Audit page, as plain functions (no React, no database), so the Node test runner can check all of it.
// The components only draw what these return.
import type { NeedsPlanNeed } from "../billing/errors.ts";
import { githubBlobUrl } from "../code-index/search-core.ts";
import { canStartFix, methodFor, type FixPlan } from "../fix/plan.ts";
import type { FixMethod, FixStatus } from "../fix/types.ts";
import type { Area } from "./catalog.ts";

export const SEVERITIES = ["critical", "high", "medium", "low"] as const;
export type Severity = (typeof SEVERITIES)[number];
export type Confidence = "high" | "medium" | "low";
export type FindingStatus = "open" | "proven" | "fixing" | "dismissed";
export type Detector = "rule" | "agent" | "live"; // who found it: code rules, an AI reviewer, or only a live check
export type AgentStatus = "queued" | "running" | "succeeded" | "failed" | "skipped";

export type AuditFindingRow = {
  id: string;
  ruleId: string;
  area: Area;
  severity: Severity;
  title: string;
  summary: string;
  fixHint: string;
  confidence: Confidence;
  detector: Detector;
  status: FindingStatus;
  filePath: string | null;
  line: number | null;
  endLine: number | null;
  quote: string | null; // the saved code quote (plain text, never HTML)
  liveChecks: LiveCheckRow[]; // newest first; empty until a live check has looked at it
  canRecheck: boolean; // a live check exists for this rule and the finding is still open or proven
  fix?: FixSummary | null; // the newest fix for this finding, if there is one
};

export type LiveCheckResult = "proven" | "not_reproduced" | "inconclusive";
export type LiveCheckRow = { checkId: string; result: LiveCheckResult; summary: string; checkedAt: string };

export const AREA_LABEL: Record<Area, string> = { security: "Security", rls: "Database rules", performance: "Performance", ai_cost: "AI costs", supabase_config: "Supabase settings" };

// ── findings ──────────────────────────────────────────────────────────────────────────────────────────────

export const severityCounts = (findings: readonly { severity: Severity }[]): Record<Severity, number> => {
  const counts: Record<Severity, number> = { critical: 0, high: 0, medium: 0, low: 0 };
  for (const finding of findings) counts[finding.severity] += 1;
  return counts;
};

// Worst first, then the same order every time (area, file, line). Groups with nothing in them are left out.
export function groupBySeverity<T extends AuditFindingRow>(findings: readonly T[]): { severity: Severity; findings: T[] }[] {
  return SEVERITIES.flatMap((severity) => {
    const mine = findings
      .filter((finding) => finding.severity === severity)
      .sort((a, b) => a.area.localeCompare(b.area) || (a.filePath ?? "").localeCompare(b.filePath ?? "") || (a.line ?? 0) - (b.line ?? 0) || a.id.localeCompare(b.id));
    return mine.length > 0 ? [{ severity, findings: mine }] : [];
  });
}

export function splitDismissed<T extends { status: FindingStatus }>(findings: readonly T[]): { active: T[]; dismissed: T[] } {
  return { active: findings.filter((finding) => finding.status !== "dismissed"), dismissed: findings.filter((finding) => finding.status === "dismissed") };
}

export const originLabel = (detector: Detector, confidence: Confidence): string => (detector === "rule" ? "Rule" : detector === "live" ? "Found in your live database" : `AI · ${confidence} confidence`);

// The AI was unsure: the finding is real text from the code, but a live check (Day 17) has to confirm it. Gone once one has looked.
export const needsLiveCheck = (finding: { detector: Detector; confidence: Confidence; status?: FindingStatus; liveChecks?: readonly unknown[] }): boolean =>
  finding.detector === "agent" && finding.confidence === "low" && finding.status !== "proven" && (finding.liveChecks?.length ?? 0) === 0;

// ── live proof ────────────────────────────────────────────────────────────────────────────────────────────

export type ProofState = "proven" | "not_reproduced" | "couldnt_check" | "code_only";

export const PROOF_LABEL: Record<ProofState, string> = { proven: "Proven live", not_reproduced: "Not reproduced", couldnt_check: "Couldn't check", code_only: "Code evidence only" };

// The badge. The finding's status comes first, then the live check rows. An old "proven" row on a finding that is no longer "proven"
// (dismissed, then reopened) is history, so the badge falls back to "Code evidence only" until it is checked again.
// A finding that only the live check found has no code to fall back on: where others say "code evidence only", it says "couldn't check".
export function proofState(status: FindingStatus, checks: readonly { result: LiveCheckResult }[], detector?: Detector): ProofState {
  if (status === "proven") return "proven";
  const unproven: ProofState = detector === "live" ? "couldnt_check" : "code_only";
  if (checks.length === 0) return unproven;
  const has = (result: LiveCheckResult) => checks.some((check) => check.result === result);
  if (has("proven")) return unproven;
  return has("not_reproduced") ? "not_reproduced" : "couldnt_check";
}

export type LiveStatus = "skipped" | "ran" | "failed";
export type LiveHeader = { text: string; message: string | null; setUp: boolean };

const LIVE_FAILED = "Live checks couldn't run this time. Your code results are complete.";

// The one line under the page title. `active`: an audit is running right now.
export function liveHeader(input: { enabled: boolean; active: boolean; scan: { liveStatus: LiveStatus; liveMessage: string | null } | null; provenCount: number }): LiveHeader {
  const line = (text: string, message: string | null = null): LiveHeader => ({ text: `Live checks: ${text}`, message, setUp: false });
  if (!input.enabled) return { text: "Live checks: off", message: null, setUp: true };
  if (input.active) return line("they run at the end of this audit");
  const next = line("on · they run with your next audit");
  const { scan } = input;
  if (!scan) return next;
  if (scan.liveStatus === "ran") return line(`ran · ${input.provenCount} proven`, scan.liveMessage);
  if (scan.liveStatus === "failed") return line("failed", scan.liveMessage ?? LIVE_FAILED);
  return scan.liveMessage ? line("skipped", scan.liveMessage) : next;
}

// The server action behind "Re-check" (the design preview passes a harmless one).
export type RecheckResult = { ok: true; message: string } | { ok: false; message: string };
export type RecheckAction = (slug: string, findingId: string) => Promise<RecheckResult>;

// ── the quote ─────────────────────────────────────────────────────────────────────────────────────────────

// Characters that change how text LOOKS without being visible: zero-width and direction marks ("Trojan Source"). Removed from everything
// we print out of a repository (quote, title, summary, path).
export const stripInvisible = (text: string): string => text.replace(/[\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff]/g, "");

const MAX_QUOTE_LINES = 6;
const MAX_LINE_LENGTH = 200;

// At most 6 lines of at most 200 characters; control characters and terminal escapes removed (tab and line breaks stay).
// The result is only ever shown as TEXT (a React child), never as HTML.
export function clampQuote(text: string, maxLines = MAX_QUOTE_LINES): { text: string; truncated: boolean } {
  const cleaned = stripInvisible(text).replace(/\r\n?/g, "\n").replace(/[\u0000-\u0008\u000b-\u001f\u007f-\u009f]/g, "");
  const lines = cleaned.split("\n");
  while (lines.length > 0 && lines[lines.length - 1]?.trim() === "") lines.pop();
  let truncated = lines.length > maxLines;
  const kept = lines.slice(0, maxLines).map((line) => {
    if (line.length <= MAX_LINE_LENGTH) return line;
    truncated = true;
    return `${line.slice(0, MAX_LINE_LENGTH)}…`;
  });
  return { text: kept.join("\n"), truncated };
}

// `evidence.data` is JSON from the database. Believe nothing: only a string `quote` is used.
export function quoteFromEvidence(data: unknown): string | null {
  if (typeof data !== "object" || data === null || Array.isArray(data)) return null;
  const quote = (data as Record<string, unknown>).quote;
  return typeof quote === "string" && quote.trim() !== "" ? quote : null;
}

// ── the GitHub link ───────────────────────────────────────────────────────────────────────────────────────

// .../blob/<commit>/<path>#L<a>-L<b>. null (so the page shows the path as plain text) when anything is missing or not safe.
export function findingLink(repoFullName: string, commitSha: string | null, finding: { filePath: string | null; line: number | null; endLine: number | null }): string | null {
  if (!commitSha || !finding.filePath || finding.line === null) return null;
  const end = finding.endLine !== null && finding.endLine >= finding.line ? finding.endLine : finding.line;
  return githubBlobUrl(repoFullName, commitSha, finding.filePath, finding.line, end);
}

export const placeLabel = (finding: { filePath: string | null; line: number | null }): string | null => (finding.filePath ? `${finding.filePath}${finding.line ? `:${finding.line}` : ""}` : null);

// ── the agents ────────────────────────────────────────────────────────────────────────────────────────────

const isFinal = (status: AgentStatus) => status === "succeeded" || status === "failed" || status === "skipped";

// What a screen reader is told when an agent finishes between two refreshes of the page. Nothing on the first look at the page.
export function announceFinished(previous: Partial<Record<Area, AgentStatus>> | null, next: readonly { agent: Area; status: AgentStatus; findingsCount: number }[]): string {
  if (previous === null) return "";
  const parts: string[] = [];
  for (const agent of next) {
    const before = previous[agent.agent];
    if (before === undefined || isFinal(before) || !isFinal(agent.status)) continue;
    const label = AREA_LABEL[agent.agent];
    if (agent.status === "succeeded") parts.push(`${label} check finished: ${agent.findingsCount} ${agent.findingsCount === 1 ? "finding" : "findings"}`);
    else if (agent.status === "failed") parts.push(`${label} check couldn't finish`);
    else parts.push(`${label} check skipped`);
  }
  return parts.join(". ");
}

// ── the buttons ───────────────────────────────────────────────────────────────────────────────────────────

export type RunButton = "hidden" | "no_index" | "running" | "cooldown" | "ready";

// Who sees which "Run audit" button. `cooldown`: a cut-off audit that the database still counts as running (it clears it after 20 quiet minutes).
export function runButtonState(input: { canManage: boolean; hasReadyIndex: boolean; scan: { status: string; stopped: boolean; canRunAgain: boolean } | null }): RunButton {
  if (!input.canManage) return "hidden";
  const { scan } = input;
  // An audit that is going wins over "no index" (the index may have been replaced while it ran).
  if (scan && (scan.status === "running" || scan.status === "queued")) return scan.stopped ? (scan.canRunAgain ? "ready" : "cooldown") : "running";
  return input.hasReadyIndex ? "ready" : "no_index";
}

// The server action behind the Stop button. "already" = it was over by the time of the click (a second click, or a second tab).
export type StopResult = "stopped" | "already" | "forbidden" | "error";
export type StopAction = (slug: string, scanId: string) => Promise<StopResult>;

// Dismiss and Reopen only move between "open-ish" and "dismissed". A finding the server has marked fixed is never touched by a click.
export type StatusTarget = "dismissed" | "open";
export type StatusResult = { ok: true } | { ok: false; message: string };
// The server action behind the Dismiss / Reopen buttons (the design preview passes a harmless one).
export type StatusAction = (slug: string, findingId: string, target: StatusTarget) => Promise<StatusResult>;
export const statusesBefore = (target: StatusTarget): FindingStatus[] => (target === "dismissed" ? ["open", "proven", "fixing"] : ["dismissed"]);
export const canChangeStatus = (current: string, target: StatusTarget): boolean => (statusesBefore(target) as string[]).includes(current);

// ── "Ask an expert" ───────────────────────────────────────────────────────────────────────────────────────

export const EXPERT_MESSAGE_MIN = 10; // the same limits as the expert_requests table check
export const EXPERT_MESSAGE_MAX = 2000;

export type ExpertResult = { ok: true } | { ok: false; message: string };
export type ExpertAction = (slug: string, findingId: string, message: string) => Promise<ExpertResult>;

// What the person typed, trimmed and checked. The server checks again; this lets the form say what is wrong before sending.
export function validateExpertMessage(text: string): { ok: true; message: string } | { ok: false; error: string } {
  const message = stripInvisible(text).trim();
  if (message.length < EXPERT_MESSAGE_MIN) return { ok: false, error: `Please write at least ${EXPERT_MESSAGE_MIN} characters, so the expert knows what you need.` };
  if (message.length > EXPERT_MESSAGE_MAX) return { ok: false, error: `Please keep it under ${EXPERT_MESSAGE_MAX} characters (you wrote ${message.length}).` };
  return { ok: true, message };
}

// ───────────── Fix buttons (Day 18) ─────────────

export type FixSummary = {
  id: string;
  status: FixStatus;
  method: FixMethod;
  live: boolean; // generating (not stuck), waiting, approved or opened: no new fix can be started
  error: string | null; // plain English from our own code, for a failed or stale fix
};

// Success redirects to the review page. Every refusal has an `error` to read: "needs_plan" is the paywall case (Part F shows the
// upgrade, `need` says which plan); "failed" is everything else. Both carry a plain sentence in `message`.
export type FixActionResult =
  | { ok: false; error: "failed"; message: string }
  | { ok: false; error: "needs_plan"; need: NeedsPlanNeed; message: string };
export type FixAction = (slug: string, findingId: string) => Promise<FixActionResult>;

export const FIX_STATUS_LABEL: Record<FixStatus, string> = {
  generating: "Being made",
  awaiting_approval: "Waiting for review",
  approved: "Approved",
  opened: "Pull request open",
  merged: "Merged",
  closed: "Pull request closed",
  failed: "Could not be made",
  stale: "Out of date",
  discarded: "Discarded",
};

export const FIX_STOPPED = "This fix stopped unexpectedly. Please try again.";

export type FixControl = {
  link: { fixId: string; label: string } | null; // everyone who can see the finding sees the fix's status
  button: FixPlan | null; // which button to draw: only owners and admins, only on an open or proven finding with no live fix
  failure: string | null;
};

export function fixControl(input: { canManage: boolean; status: string; ruleId: string; fix?: FixSummary | null | undefined }): FixControl {
  const fix = input.fix ?? null;
  const canStart = input.canManage && canStartFix(input.status) && !fix?.live;
  const stopped = fix?.status === "generating" && !fix.live; // the run died: say so instead of "Being made" for ever
  return {
    link: fix ? { fixId: fix.id, label: FIX_STATUS_LABEL[stopped ? "failed" : fix.status] } : null,
    button: canStart ? methodFor(input.ruleId, fix) : null,
    failure: stopped ? FIX_STOPPED : fix && (fix.status === "failed" || fix.status === "stale") ? fix.error : null,
  };
}
