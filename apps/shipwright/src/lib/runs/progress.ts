// What the live progress card shows (Day 19). Pure, so the plain Node test runner can check it.
// The database (run_steps + scans) is the truth. The browser re-reads it and these helpers turn the rows into plain English.

export const RUN_STEP_STATUSES = ["queued", "running", "retrying", "done", "failed", "skipped", "canceled"] as const;
export type RunStepStatus = (typeof RUN_STEP_STATUSES)[number];

export const RUN_SCAN_STATUSES = ["queued", "running", "succeeded", "failed", "canceled"] as const;
export type RunScanStatus = (typeof RUN_SCAN_STATUSES)[number];

export type RunStepRow = { step: string; label: string; position: number; status: RunStepStatus; detail: string | null; attempt: number };
export type RunScanRow = { status: RunScanStatus; startedAt: string | null; finishedAt: string | null };
export type RunSnapshot = { scan: RunScanRow; steps: RunStepRow[] };

// Steps whose id starts with this belong to the "AI review (in parallel)" group.
export const AGENT_STEP_PREFIX = "agent:";
export const AGENT_GROUP_TITLE = "AI review (in parallel)";

// Same safe-pick idea as the audit page: a value we don't know becomes a known one instead of crashing the card.
const pick = <T extends string>(list: readonly T[], value: unknown, fallback: T): T => list.find((item) => item === value) ?? fallback;
export const toStepStatus = (value: unknown): RunStepStatus => pick(RUN_STEP_STATUSES, value, "queued");
export const toScanStatus = (value: unknown): RunScanStatus => pick(RUN_SCAN_STATUSES, value, "failed");

// A fix has its own statuses (fix_prs.status). The card only needs "is the run going, did it end well, or did it end badly":
//   generating                                  -> running (the make-fix job)
//   approved                                    -> running (the open-pr job), but "failed" when one of its steps failed (for example the
//                                                  permission is missing): the fix stays approved and the person is told what to do
//   awaiting_approval, opened, merged, closed   -> succeeded (this job did its work)
//   failed, stale, discarded, anything unknown  -> failed
export function fixRunStatus(fixStatus: unknown, steps: readonly Pick<RunStepRow, "status">[]): RunScanStatus {
  switch (fixStatus) {
    case "generating":
      return "running";
    case "approved":
      return steps.some((step) => step.status === "failed") ? "failed" : "running";
    case "awaiting_approval":
    case "opened":
    case "merged":
    case "closed":
      return "succeeded";
    default:
      return "failed";
  }
}

// The two jobs of a fix share one list of steps. The card shows one job at a time.
export const MAKE_FIX_STEP_IDS = ["read", "write", "check"] as const;
export const OPEN_PR_STEP_IDS = ["stale_check", "open_pr"] as const;

// "Is the pull-request job (open-pr) going?" for an approved fix, from its steps. none = it has not started (or never will: the send failed),
// running = it has started, stopped = one of its steps failed (a missing permission, for example).
export function prJobState(steps: readonly Pick<RunStepRow, "step" | "status">[]): "none" | "running" | "stopped" {
  const own = steps.filter((step) => (OPEN_PR_STEP_IDS as readonly string[]).includes(step.step));
  if (own.length === 0) return "none";
  return own.some((step) => step.status === "failed") ? "stopped" : "running";
}

// The card's headline for a fix: once the pull-request steps exist, it is about the pull request.
export const fixCardTitle = (steps: readonly Pick<RunStepRow, "step">[]): string =>
  steps.some((step) => step.step === "stale_check" || step.step === "open_pr") ? "Opening your pull request" : "Making your fix";

// Final = nothing will change any more, so the card stops listening and stops polling.
export const isFinal = (status: RunScanStatus): boolean => status === "succeeded" || status === "failed" || status === "canceled";

export type StepItem = { kind: "step"; step: RunStepRow } | { kind: "group"; title: string; steps: RunStepRow[] };

// Steps in position order. All the agent steps become ONE group, placed where the first agent step is.
export function groupSteps(steps: readonly RunStepRow[]): StepItem[] {
  const sorted = [...steps].sort((a, b) => a.position - b.position);
  const items: StepItem[] = [];
  let group: Extract<StepItem, { kind: "group" }> | null = null;
  for (const step of sorted) {
    if (step.step.startsWith(AGENT_STEP_PREFIX)) {
      if (!group) {
        group = { kind: "group", title: AGENT_GROUP_TITLE, steps: [] };
        items.push(group);
      }
      group.steps.push(step);
    } else {
      items.push({ kind: "step", step });
    }
  }
  return items;
}

// 0 to 100: the share of steps that are over (done or skipped). A run that ended well is always 100.
export function progressPercent(snapshot: RunSnapshot): number {
  if (snapshot.scan.status === "succeeded") return 100;
  const total = snapshot.steps.length;
  if (total === 0) return 0;
  const over = snapshot.steps.filter((step) => step.status === "done" || step.status === "skipped").length;
  return Math.min(100, Math.round((100 * over) / total));
}

// The short note under a step. `detail` is plain English written by the workflow (never code or model text).
export function stepNote(step: RunStepRow): string | null {
  if (step.status === "retrying") return "Trying again";
  if (step.status === "failed") return "Couldn't check this time";
  if (step.status === "skipped") return step.detail ?? "Skipped";
  if (step.status === "canceled") return "Stopped";
  return step.detail;
}

// What a screen reader hears: ONLY steps whose status changed since the last look, never a tick. The first look says nothing.
export function announcement(previous: readonly RunStepRow[], next: readonly RunStepRow[]): string {
  if (previous.length === 0) return "";
  const before = new Map(previous.map((step) => [step.step, step.status]));
  const lines: string[] = [];
  for (const step of [...next].sort((a, b) => a.position - b.position)) {
    const was = before.get(step.step);
    if (was === undefined || was === step.status) continue;
    if (step.status === "running") lines.push(`${step.label}: started.`);
    else if (step.status === "retrying") lines.push(`${step.label}: trying again.`);
    else if (step.status === "done") lines.push(`${step.label}: done.`);
    else if (step.status === "failed") lines.push(`${step.label}: couldn't check this time.`);
    else if (step.status === "skipped") lines.push(`${step.label}: skipped.`);
    else if (step.status === "canceled") lines.push(`${step.label}: stopped.`);
  }
  return lines.join(" ");
}

// "Waiting to start", "42 s" or "3 min 05 s". `nowMs` is passed in so the test is exact. After the end, time stops at `finishedAt`.
export function elapsedLabel(startedAt: string | null, nowMs: number, finishedAt: string | null = null): string {
  if (!startedAt) return "Waiting to start";
  const start = Date.parse(startedAt);
  if (Number.isNaN(start)) return "Waiting to start";
  const end = finishedAt ? Date.parse(finishedAt) : nowMs;
  const seconds = Math.max(0, Math.floor(((Number.isNaN(end) ? nowMs : end) - start) / 1000));
  if (seconds < 60) return `${seconds} s`;
  return `${Math.floor(seconds / 60)} min ${String(seconds % 60).padStart(2, "0")} s`;
}
