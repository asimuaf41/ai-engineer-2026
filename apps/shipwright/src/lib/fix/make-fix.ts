// makeFix: turns ONE finding into a patch that is ready for a human to review. A free template for the four database rules, the
// AI agent for the others. Server only.
//
// prepareFix does the quick checks and makes the row (the button calls it). runFix does the work: the `make-fix` workflow calls it
// (Day 19, part 4), so a crash or a deploy never loses the fix. makeFix does both in one go, for the eval script (no workflow).
//
// Order (and why it is safe to die in the middle: a fix that is not finished is "generating" and the database fails it after 10 minutes):
//   check the finding -> start the fix row (one active fix per finding) -> read the scanned code from the index (memory only)
//   -> template or agent -> apply -> guard -> checks -> save the draft (the database hashes the diff and freezes it).
// Any refusal or failed check ends in failFix with a plain sentence. This module NEVER calls a GitHub write API, never writes to
// disk and never runs the founder's code. Logs: ids and counts only, never code.
import "server-only";
import { isAuditAIConfigured } from "@/env";
import { loadAuditInputs } from "@/lib/audit/db";
import { getAppForIndex } from "@/lib/code-index/db";
import { runFixAgentLive } from "@/lib/fix/agent/live";
import { COULD_NOT_FINISH } from "@/lib/fix/agent/run-fix-agent";
import { buildFix } from "@/lib/fix/build-fix";
import { failFix, FixAlreadyActiveError, findActiveFix, findActiveFixForRule, findNewestFix, loadFindingForFix, loadFixBase, loadFixToMake, loadGithubInstallation, recordFixUsage, saveFixDraft, startFix, type FixBase, type FixFinding, type FixSpend } from "@/lib/fix/db";
import { canStartFix, isLiveFix, methodFor, sharesOnePatch, TOO_MANY_AI_FIXES } from "@/lib/fix/plan";
import { RepoReadError } from "@/lib/fix/repo-errors";
import { TEMPLATES } from "@/lib/fix/templates";
import type { FixMethod, FixStatus } from "@/lib/fix/types";
import { allowAiFix } from "@/lib/search-rate-limit";

export const TEMPLATE_DEADLINE_MS = 20_000;
// The agent stops itself after 120 seconds. These also cover the reads around it: the signal stops the paid run first (so its cost
// is still recorded), and the outer limit is the backstop.
export const AGENT_ABORT_MS = 140_000;
export const AGENT_DEADLINE_MS = 150_000;
const COMMIT_SHA = /^[0-9a-f]{40}$/;

// The finding cannot get a fix right now (or ever). The message is plain English and safe to show. No fix row was made.
export class FixNotAvailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FixNotAvailableError";
  }
}

// The fix was started and then stopped for a reason a person can read. It becomes the fix's `error`.
class FixStop extends Error {
  spent: FixSpend | undefined; // what an AI run cost before it stopped
  constructor(message: string, spent?: FixSpend) {
    super(message);
    this.spent = spent;
  }
}

export type MakeFixResult = {
  fixId: string;
  appId: string;
  status: FixStatus;
  existing: boolean; // true: a fix for this finding was already active, this is that one
  error?: string; // set when status is "failed"
};

export type PreparedFix = {
  fixId: string;
  appId: string;
  method: FixMethod;
  status: FixStatus; // "generating" for a new fix; for an existing one, where it stands
  existing: boolean; // true: a fix for this finding was already active, this is that one (nothing to run or send)
};

const alreadyThere = (appId: string, method: FixMethod, active: { id: string; status: FixStatus }): PreparedFix => ({
  fixId: active.id,
  appId,
  method,
  status: active.status,
  existing: true,
});

// The quick checks and the row. Nothing slow happens here, and no AI runs: the caller starts the workflow next.
// `checkPlan` is the EARLY plan check (the action gives it: it reads the plan as the signed-in person). It throws NeedsPlanError, and runs before
// anything is spent: no AI-fix slot, no fix row. The database's gated_start_fix is still the real door; this saves the work before it.
export async function prepareFix(input: { orgId: string; findingId: string; userId: string; checkPlan: (appId: string) => Promise<void> }): Promise<PreparedFix> {
  const { orgId } = input;
  const finding = await loadFindingForFix({ orgId, findingId: input.findingId });
  if (!finding) throw new FixNotAvailableError("We couldn't find this finding.");
  if (!canStartFix(finding.status)) throw new FixNotAvailableError("This finding is not open any more, so there is nothing to fix.");

  const plan = methodFor(finding.ruleId, await findNewestFix({ orgId, findingId: finding.id }));
  if (plan === "manual") throw new FixNotAvailableError("A pull request can't solve this one. Follow the steps instead.");
  if (plan === "expert") throw new FixNotAvailableError("This one needs a person to decide. Ask an expert.");
  if (plan === "template" && !TEMPLATES[finding.ruleId]) throw new FixNotAvailableError("We don't have a recipe for this one. Ask an expert.");

  await input.checkPlan(finding.appId);

  if (!validBase(await loadFixBase({ orgId, appId: finding.appId }))) {
    throw new FixNotAvailableError("Run an audit first. A fix is made from the code of your latest audit.");
  }

  // One patch covers every finding of some rules: show the fix that is already there instead of making the same migration again.
  // (Two clicks in the very same moment could still both start: the database's one-active-fix rule is per finding.)
  if (sharesOnePatch(finding.ruleId)) {
    const shared = await findActiveFixForRule({ orgId, appId: finding.appId, ruleId: finding.ruleId, symbol: finding.symbol });
    if (shared) return alreadyThere(finding.appId, plan, shared);
  }

  // The AI costs money, so everything that could stop it is checked before a row is made or a slot is used.
  if (plan === "agent") {
    const active = await findActiveFix({ orgId, findingId: finding.id });
    // A live fix is shown. A "generating" row older than 10 minutes is a dead run, which startFix clears.
    if (active && isLiveFix(active, Date.now())) return alreadyThere(finding.appId, plan, active);
    if (!isAuditAIConfigured()) throw new FixNotAvailableError("The AI fixer is not set up on this server yet.");
    if ((await loadGithubInstallation({ orgId, appId: finding.appId })) === null) {
      throw new FixNotAvailableError("We can't read your code on GitHub. Reconnect GitHub for this app, then try again.");
    }
    if (!(await allowAiFix(finding.appId)).ok) throw new FixNotAvailableError(TOO_MANY_AI_FIXES);
  }

  try {
    const fixId = await startFix({ orgId, findingId: finding.id, method: plan, userId: input.userId });
    return { fixId, appId: finding.appId, method: plan, status: "generating", existing: false };
  } catch (error) {
    if (error instanceof FixAlreadyActiveError) {
      const active = await findActiveFix({ orgId, findingId: finding.id });
      if (active) return alreadyThere(finding.appId, plan, active);
    }
    throw error;
  }
}

const validBase = (base: FixBase | null): base is FixBase & { commitSha: string } => base !== null && base.commitSha !== null && COMMIT_SHA.test(base.commitSha);

// The three things the founder sees while a fix is made. Display only: the work is one durable step.
export type FixStage = "read" | "write" | "check";

// The person discarded the fix while it was being made (the database told the workflow to stop). End quietly.
export class FixRunStopped extends Error {
  constructor() {
    super("The fix was stopped.");
    this.name = "FixRunStopped";
  }
}

export type RunFixResult =
  | { ran: false; status: FixStatus | null } // nothing to do: it was already made, failed, discarded, or is not ours
  | { ran: true; status: "awaiting_approval" | "failed"; error?: string };

// Makes the patch for a fix that prepareFix started. Safe to run twice: a fix that is no longer "generating" is left alone.
// `retry`: the caller will try again if this throws. A template that hit an unexpected error then throws instead of failing the fix.
// The AI is never retried on an error it returns (it costs money): that ends the fix with what it cost. (A crash in the middle of an AI run
// can still start the step again: the cost of that first run is then not recorded.)
export async function runFix(input: { orgId: string; fixId: string; retry?: boolean; onProgress?: (stage: FixStage) => Promise<void> }): Promise<RunFixResult> {
  const { orgId, fixId } = input;
  const row = await loadFixToMake({ orgId, fixId });
  if (!row || row.status !== "generating") return { ran: false, status: row?.status ?? null };
  const tag = `[fix ${fixId.slice(0, 8)}]`;
  const fail = async (message: string, spent?: FixSpend): Promise<RunFixResult> => {
    try {
      await failFix({ orgId, fixId, error: message, spent });
    } catch (inner) {
      console.warn(`${tag} could not mark the fix failed: ${inner instanceof Error ? inner.name : "unknown"}`);
    }
    return { ran: true, status: "failed", error: message };
  };

  const finding = await loadFindingForFix({ orgId, findingId: row.findingId });
  if (!finding) return fail("We couldn't find this finding.");
  const base = await loadFixBase({ orgId, appId: finding.appId });
  if (!validBase(base)) return fail("Run an audit first. A fix is made from the code of your latest audit.");

  const work: Work = { orgId, finding, fixId, indexId: base.indexId, baseSha: base.commitSha, onProgress: input.onProgress };
  const startedAt = Date.now();
  try {
    if (row.method === "agent") await runAgentFix(work);
    else await runTemplateFix(work);
    console.info(`${tag} ${finding.ruleId} ${row.method} ok ${Date.now() - startedAt}ms`);
    return { ran: true, status: "awaiting_approval" };
  } catch (error) {
    if (error instanceof FixRunStopped) return { ran: false, status: "discarded" };
    const known = error instanceof FixStop || error instanceof RepoReadError;
    console.warn(`${tag} ${finding.ruleId} ${row.method} failed: ${error instanceof Error ? error.name : "unknown"}`);
    // An unexpected error in a free template is worth another try. A known refusal or any AI failure is final.
    if (!known && row.method === "template" && input.retry) throw error;
    const fallback = row.method === "agent" ? COULD_NOT_FINISH : "We couldn't make this fix. Please try again.";
    return fail(known ? error.message : fallback, error instanceof FixStop ? error.spent : undefined);
  }
}

// prepareFix + runFix in one go, for scripts (eval-fix, try-fix). No workflow, no pull request.
export async function makeFix(input: { orgId: string; findingId: string; userId: string }): Promise<MakeFixResult> {
  // No early plan check here (scripts have no signed-in person to read the plan as); the database's gated_start_fix still decides.
  const prepared = await prepareFix({ ...input, checkPlan: async () => {} });
  const made = { fixId: prepared.fixId, appId: prepared.appId, existing: prepared.existing };
  if (prepared.existing) return { ...made, status: prepared.status };
  const result = await runFix({ orgId: input.orgId, fixId: prepared.fixId });
  return result.ran ? { ...made, status: result.status, ...(result.error ? { error: result.error } : {}) } : { ...made, status: result.status ?? "failed" };
}

type Work = { orgId: string; finding: FixFinding; fixId: string; indexId: string; baseSha: string; onProgress?: (stage: FixStage) => Promise<void> };

// A real limit: a slow database, GitHub or model is cut off, not only checked between steps. (The abandoned work only reads; the
// one write, saveFixDraft, is after it.)
function deadline(ms: number, message: string) {
  const startedAt = Date.now();
  return <T,>(work: Promise<T>): Promise<T> => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const tooLong = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new FixStop(message)), Math.max(ms - (Date.now() - startedAt), 0));
    });
    return Promise.race([work, tooLong]).finally(() => clearTimeout(timer));
  };
}

async function runTemplateFix({ orgId, finding, fixId, indexId, baseSha, onProgress }: Work): Promise<void> {
  const within = deadline(TEMPLATE_DEADLINE_MS, "This took too long. Please try again.");
  await onProgress?.("read");
  const inputs = await within(loadAuditInputs({ orgId, appId: finding.appId, indexId, chunkKinds: ["migration"] }));
  const migrationFiles = inputs.files.filter((file) => file.kind === "migration");
  const built = await within(
    buildFix({
      finding: { ruleId: finding.ruleId, symbol: finding.symbol, path: finding.path, fingerprint: finding.fingerprint },
      migrations: { files: migrationFiles, chunksByPath: inputs.chunksByPath },
      knownEnvVars: new Set(inputs.files.flatMap((file) => file.envVars)),
      existingPaths: new Set(inputs.files.map((file) => file.path)),
      baseSha,
      now: new Date(),
      readOriginals: (paths) => readOriginals({ orgId, appId: finding.appId, paths, sha: baseSha }),
      onStage: onProgress,
    }),
  );
  if (!built.ok) throw new FixStop(built.message);
  await saveFixDraft({ orgId, fixId, draft: built.draft });
}

async function runAgentFix({ orgId, finding, fixId, indexId, baseSha, onProgress }: Work): Promise<void> {
  const within = deadline(AGENT_DEADLINE_MS, COULD_NOT_FINISH);
  await onProgress?.("read");
  // The AI reads and writes in one run; the card moves on to "Writing the fix" when it starts and to "Checking it" when it is back.
  await onProgress?.("write");
  const result = await within(runFixAgentLive({ orgId, finding, indexId, baseSha, abortSignal: AbortSignal.timeout(AGENT_ABORT_MS) }));
  const spent: FixSpend = { model: result.model, promptVersion: result.promptVersion, inputTokens: result.inputTokens, outputTokens: result.outputTokens, costUsd: result.costUsd };
  // Every AI attempt is a usage row, also a failed one: it was paid for. A failed write here must never lose the fix.
  if (result.inputTokens + result.outputTokens > 0 || result.costUsd > 0) {
    await recordFixUsage({ orgId, appId: finding.appId, fixId, promptVersion: result.promptVersion, tokens: result.inputTokens + result.outputTokens, costUsd: result.costUsd }).catch((error: unknown) =>
      console.warn(`[fix ${fixId.slice(0, 8)}] could not record usage: ${error instanceof Error ? error.name : "unknown"}`),
    );
  }
  if (result.status === "fixed") await onProgress?.("check");
  if (result.status !== "fixed") throw new FixStop(result.message, spent);
  const { fix } = result;
  try {
    await saveFixDraft({
      orgId,
      fixId,
      draft: { ...spent, baseSha, edits: fix.edits, diff: fix.diff, ...fix.stats, note: fix.note, risk: fix.risk, checks: fix.checks },
    });
  } catch (error) {
    console.warn(`[fix ${fixId.slice(0, 8)}] could not save the draft: ${error instanceof Error ? error.name : "unknown"}`);
    throw new FixStop("We couldn't save this fix. Please try again.", spent); // keeps what the run cost
  }
}

// The files an edit changes, at the scanned commit, through the GitHub App installation linked to this app. Read only.
export async function readOriginals(input: { orgId: string; appId: string; paths: readonly string[]; sha: string }): Promise<Map<string, string>> {
  const app = await getAppForIndex({ orgId: input.orgId, appId: input.appId });
  const installationId = await loadGithubInstallation({ orgId: input.orgId, appId: input.appId });
  if (!app || installationId === null) throw new RepoReadError();
  const { readFilesAtSha } = await import("@/lib/fix/repo-files"); // loaded only when an edit really changes an existing file
  return readFilesAtSha({ installationId, repoFullName: app.repoFullName }, input.paths, input.sha);
}
