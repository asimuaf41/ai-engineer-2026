// What the review page shows for one fix, read as the signed-in person (RLS decides the rows, column grants hide cost and model).
// The note and checks are JSON saved by our own code; they are still read carefully, so an old or odd row never breaks the page.
import { z } from "zod";
import type { createClient } from "@/lib/supabase/server";
import { toStepStatus, toScanStatus, fixRunStatus, type RunStepRow, type RunSnapshot } from "../runs/progress";
import { FIX_STOPPED, proofState, stripInvisible, type Detector, type FindingStatus, type LiveCheckResult } from "../audit/view-model";
import { isLiveFix } from "./plan";
import { showHiddenLines } from "./diff-parse";
import type { FixMethod, FixRisk, FixStatus } from "./types";
import { canRetryFix, retriesWithAI, safePrUrl, type FixPageData } from "./view-model";

type Db = Awaited<ReturnType<typeof createClient>>;

// Notes hold names taken from the founder's repository, so invisible characters are removed from every sentence.
const text = z.string().transform(stripInvisible);
const Note = z.object({
  whatWasWrong: text,
  whatWeChanged: text,
  risk: text,
  howToTest: z.array(text),
  howToUndo: text,
  setupSteps: z.array(text),
  // SQL somebody may copy and run: hidden characters are shown, never silently removed.
  undoSql: z.string().transform(showHiddenLines).optional(),
});
const Checks = z.object({ applies: z.boolean(), parses: z.boolean(), ruleRerun: z.enum(["gone", "still_there", "n/a"]) });
const Flags = z.object({ flags: z.array(text) });
const LiveResult = z.enum(["proven", "not_reproduced", "inconclusive"]);

// null = no such fix for this app of this workspace.
export async function loadFixPage(input: { db: Db; slug: string; orgId: string; appId: string; fixId: string; canManage: boolean }): Promise<FixPageData | null> {
  const { data, error } = await input.db
    .from("fix_prs")
    .select("status, method, risk, error, note, checks, diff, patch_sha256, pr_url, pr_checked_at, created_at, finding_id, findings!inner(title, status, detector, rule_id, evidence(check_id, result))")
    .eq("id", input.fixId)
    .eq("org_id", input.orgId)
    .eq("app_id", input.appId)
    .maybeSingle();
  if (error) throw new Error(`Could not read the fix (code ${error.code}).`);
  if (!data) return null;
  // A run that died leaves "generating" behind: show it as failed instead of "making your fix" for ever.
  const stopped = data.status === "generating" && !isLiveFix({ status: data.status, createdAt: data.created_at }, Date.now());
  const status = (stopped ? "failed" : data.status) as FixStatus;
  const finding = data.findings;
  // The first data of the live card. A dead run (shown as failed above) has no card.
  let progress: RunSnapshot | null = null;
  if (status === "generating" || status === "approved") {
    const steps = await input.db.from("run_steps").select("step, label, position, status, detail, attempt").eq("fix_id", input.fixId).eq("org_id", input.orgId).order("position", { ascending: true });
    if (steps.error) throw new Error(`Could not read the fix steps (code ${steps.error.code}).`);
    const rows: RunStepRow[] = steps.data.map((step) => ({ step: step.step, label: step.label, position: step.position, status: toStepStatus(step.status), detail: step.detail, attempt: step.attempt }));
    progress = { scan: { status: toScanStatus(fixRunStatus(status, rows)), startedAt: data.created_at, finishedAt: null }, steps: rows };
  }
  const liveChecks = finding.evidence.flatMap((item) => {
    const result = LiveResult.safeParse(item.result);
    return item.check_id && result.success ? [{ result: result.data satisfies LiveCheckResult }] : [];
  });
  const note = Note.safeParse(data.note);
  const checks = Checks.safeParse(data.checks);
  const flags = Flags.safeParse(data.checks);
  const retry = { status, canManage: input.canManage, findingStatus: finding.status, ruleId: finding.rule_id, method: data.method as FixMethod, error: data.error };
  return {
    slug: input.slug,
    appId: input.appId,
    fixId: input.fixId,
    findingId: data.finding_id,
    title: stripInvisible(finding.title),
    proof: proofState(finding.status as FindingStatus, liveChecks, finding.detector as Detector),
    status,
    method: data.method as FixMethod,
    canManage: input.canManage,
    canRetry: canRetryFix(retry),
    retryWithAI: retriesWithAI(retry),
    stopped,
    // A fix that was shown for review always has all three. A failed or unfinished one has none, and that is normal.
    unreadable: status !== "failed" && status !== "generating" && !(note.success && checks.success && flags.success),
    error: stopped ? FIX_STOPPED : data.error,
    note: note.success ? note.data : null,
    risk: data.risk as FixRisk | null,
    checks: checks.success ? checks.data : null,
    flags: flags.success ? flags.data.flags : [],
    diff: data.diff,
    prUrl: safePrUrl(data.pr_url),
    patchSha256: data.patch_sha256,
    prCheckedAt: data.pr_checked_at,
    repoPublic: null,
    progress,
  };
}
