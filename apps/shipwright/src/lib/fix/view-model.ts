// What the fix review page shows, and who may do what in each status. Pure: the real page, the design preview and the tests use it.
import type { ProofState } from "../audit/view-model.ts";
import type { RunSnapshot } from "../runs/progress.ts";
import type { OpenPrResult } from "./github/open-pr-core.ts";
import { canStartFix, methodFor } from "./plan.ts";
import type { FixMethod, FixNote, FixRisk, FixStatus, RuleRerun } from "./types.ts";

export type FixPageData = {
  slug: string;
  appId: string;
  fixId: string;
  findingId: string;
  title: string; // the finding's title
  proof: ProofState;
  status: FixStatus;
  method: FixMethod;
  canManage: boolean; // owner or admin (the server and the database check again)
  canRetry: boolean;
  retryWithAI: boolean; // the next try would be the AI although this one was a template
  stopped: boolean; // the run died: shown as failed, but the database still says "generating", so it cannot be discarded
  unreadable: boolean; // part of what was saved cannot be shown, so nobody should approve it
  error: string | null;
  note: FixNote | null;
  risk: FixRisk | null;
  checks: { applies: boolean; parses: boolean; ruleRerun: RuleRerun } | null;
  flags: string[];
  diff: string | null;
  prUrl: string | null;
  patchSha256: string | null; // the hash of the diff on this page: approval is for exactly this
  prCheckedAt: string | null;
  repoPublic: boolean | null; // null = not asked, or we don't know
  progress: RunSnapshot | null; // the live card's first data (steps), only while the fix is being made or approved
};

export type DiscardResult = { ok: true } | { ok: false; message: string };
export type DiscardAction = (slug: string, appId: string, fixId: string) => Promise<DiscardResult>;

export type FixTarget = { slug: string; appId: string; fixId: string };
// What "Approve" answers (Day 19, part 4): the diff is approved and the `open-pr` workflow was started (`started`), or the approval is saved
// but the job could not be started (`needs: "start"`: show a Retry button, which sends the SAME event again).
export type ApproveResult = OpenPrResult | { ok: true; started: true } | { ok: false; needs: "start"; message: string };
export const START_FAILED = "Approved. Starting the PR failed.";
export type ApproveAction = (input: FixTarget & { patchSha256: string }) => Promise<ApproveResult>;
export type RetryStartAction = (input: FixTarget) => Promise<ApproveResult>;
export type OpenPrAction = (input: FixTarget) => Promise<OpenPrResult>;
export type RefreshActionResult = { ok: true } | { ok: false; message: string };
export type RefreshAction = (input: FixTarget) => Promise<RefreshActionResult>;

export const PR_REFRESH_AFTER_MS = 2 * 60 * 1000;

// Only an open pull request can still change in our records.
export const needsPrRefresh = (status: FixStatus, checkedAt: string | null, now: number): boolean =>
  status === "opened" && (checkedAt === null || now - Date.parse(checkedAt) > PR_REFRESH_AFTER_MS);

export const methodLabel = (method: FixMethod): string => (method === "template" ? "Template · free" : "AI fix");

export const RISK_LABEL: Record<FixRisk, string> = { low: "Low risk", medium: "Medium risk", high: "High risk" };

// The saved sentence starts with its level ("Medium: screens…"); the badge already says that, so only the why is left.
export const riskReason = (sentence: string): string => sentence.replace(/^(low|medium|high)\s*(risk)?\s*[:.]\s*/i, "").replace(/^./, (first) => first.toUpperCase());

export type CheckChip = { label: string; tone: "good" | "bad" | "neutral" };

export function checkChips(checks: NonNullable<FixPageData["checks"]>): CheckChip[] {
  const rerun: Record<RuleRerun, CheckChip> = {
    gone: { label: "Problem gone", tone: "good" },
    still_there: { label: "Problem still there", tone: "bad" },
    "n/a": { label: "Checked by a human only", tone: "neutral" },
  };
  return [
    checks.applies ? { label: "Applies cleanly", tone: "good" } : { label: "Does not apply", tone: "bad" },
    checks.parses ? { label: "Code still parses", tone: "good" } : { label: "Code does not parse", tone: "bad" },
    rerun[checks.ruleRerun],
  ];
}

// The same rule as the database (server.discard_fix): only before anything is on GitHub.
export const canDiscard = (status: FixStatus, canManage: boolean): boolean =>
  canManage && (status === "awaiting_approval" || status === "approved" || status === "failed" || status === "stale");

// "Try again" / "Make a new fix": only for a dead fix, an admin, a finding that is still open, and a rule a pull request can solve.
type RetryInput = { status: FixStatus; canManage: boolean; findingStatus: string; ruleId: string; method: FixMethod; error: string | null };
const nextMethod = (input: RetryInput) => methodFor(input.ruleId, { method: input.method, error: input.error });

export const canRetryFix = (input: RetryInput): boolean =>
  input.canManage && (input.status === "failed" || input.status === "stale") && canStartFix(input.findingStatus) && (nextMethod(input) === "template" || nextMethod(input) === "agent");

export const retriesWithAI = (input: RetryInput): boolean => canRetryFix(input) && input.method === "template" && nextMethod(input) === "agent";

// A link is only drawn for a real GitHub pull request address, never for whatever text is in the column.
export const safePrUrl = (url: string | null): string | null => (url !== null && /^https:\/\/github\.com\/[\w.-]+\/[\w.-]+\/pull\/\d+$/.test(url) ? url : null);
