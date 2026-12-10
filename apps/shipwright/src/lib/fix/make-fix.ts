// makeFix: turns ONE finding into a patch that is ready for a human to review. A free template for the four database rules, the
// AI agent for the others. Server only.
//
// beginFix does the quick checks and makes the row; `run` does the work. The button runs a template at once and an AI fix after the
// response (it can take 2 minutes). makeFix does both, for the script.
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
import { failFix, FixAlreadyActiveError, findActiveFix, findActiveFixForRule, findNewestFix, loadFindingForFix, loadFixBase, loadGithubInstallation, saveFixDraft, startFix, type FixFinding, type FixSpend } from "@/lib/fix/db";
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

export type BegunFix = {
  method: FixMethod;
  result: MakeFixResult; // status "generating" while there is still work to do
  run: (() => Promise<MakeFixResult>) | null; // null: an active fix already exists
};

const alreadyThere = (appId: string, method: FixMethod, active: { id: string; status: FixStatus }): BegunFix => ({
  method,
  result: { fixId: active.id, appId, status: active.status, existing: true },
  run: null,
});

export async function beginFix(input: { orgId: string; findingId: string; userId: string; now?: Date }): Promise<BegunFix> {
  const { orgId } = input;
  const finding = await loadFindingForFix({ orgId, findingId: input.findingId });
  if (!finding) throw new FixNotAvailableError("We couldn't find this finding.");
  if (!canStartFix(finding.status)) throw new FixNotAvailableError("This finding is not open any more, so there is nothing to fix.");

  const plan = methodFor(finding.ruleId, await findNewestFix({ orgId, findingId: finding.id }));
  if (plan === "manual") throw new FixNotAvailableError("A pull request can't solve this one. Follow the steps instead.");
  if (plan === "expert") throw new FixNotAvailableError("This one needs a person to decide. Ask an expert.");
  if (plan === "template" && !TEMPLATES[finding.ruleId]) throw new FixNotAvailableError("We don't have a recipe for this one. Ask an expert.");

  const base = await loadFixBase({ orgId, appId: finding.appId });
  if (!base || !base.commitSha || !COMMIT_SHA.test(base.commitSha)) {
    throw new FixNotAvailableError("Run an audit first. A fix is made from the code of your latest audit.");
  }
  const baseSha = base.commitSha;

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

  let fixId: string;
  try {
    fixId = await startFix({ orgId, findingId: finding.id, method: plan, userId: input.userId });
  } catch (error) {
    if (error instanceof FixAlreadyActiveError) {
      const active = await findActiveFix({ orgId, findingId: finding.id });
      if (active) return alreadyThere(finding.appId, plan, active);
    }
    throw error;
  }

  const made = (status: FixStatus, error?: string): MakeFixResult => ({ fixId, appId: finding.appId, status, existing: false, ...(error ? { error } : {}) });
  const work = { orgId, finding, fixId, indexId: base.indexId, baseSha, now: input.now };

  const run = async (): Promise<MakeFixResult> => {
    const startedAt = Date.now();
    try {
      if (plan === "agent") await runAgentFix(work);
      else await runTemplateFix(work);
      console.info(`[fix ${fixId.slice(0, 8)}] ${finding.ruleId} ${plan} ok ${Date.now() - startedAt}ms`);
      return made("awaiting_approval");
    } catch (error) {
      const fallback = plan === "agent" ? COULD_NOT_FINISH : "We couldn't make this fix. Please try again.";
      const message = error instanceof FixStop ? error.message : error instanceof RepoReadError ? error.message : fallback;
      console.warn(`[fix ${fixId.slice(0, 8)}] ${finding.ruleId} ${plan} failed: ${error instanceof Error ? error.name : "unknown"}`);
      try {
        await failFix({ orgId, fixId, error: message, spent: error instanceof FixStop ? error.spent : undefined });
      } catch (inner) {
        console.warn(`[fix ${fixId.slice(0, 8)}] could not mark the fix failed: ${inner instanceof Error ? inner.name : "unknown"}`);
      }
      return made("failed", message);
    }
  };

  return { method: plan, result: made("generating"), run };
}

export async function makeFix(input: { orgId: string; findingId: string; userId: string; now?: Date }): Promise<MakeFixResult> {
  const begun = await beginFix(input);
  return begun.run ? begun.run() : begun.result;
}

type Work = { orgId: string; finding: FixFinding; fixId: string; indexId: string; baseSha: string; now?: Date };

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

async function runTemplateFix({ orgId, finding, fixId, indexId, baseSha, now }: Work): Promise<void> {
  const within = deadline(TEMPLATE_DEADLINE_MS, "This took too long. Please try again.");
  const inputs = await within(loadAuditInputs({ orgId, appId: finding.appId, indexId, chunkKinds: ["migration"] }));
  const migrationFiles = inputs.files.filter((file) => file.kind === "migration");
  const built = await within(
    buildFix({
      finding: { ruleId: finding.ruleId, symbol: finding.symbol, path: finding.path, fingerprint: finding.fingerprint },
      migrations: { files: migrationFiles, chunksByPath: inputs.chunksByPath },
      knownEnvVars: new Set(inputs.files.flatMap((file) => file.envVars)),
      existingPaths: new Set(inputs.files.map((file) => file.path)),
      baseSha,
      now: now ?? new Date(),
      readOriginals: (paths) => readOriginals({ orgId, appId: finding.appId, paths, sha: baseSha }),
    }),
  );
  if (!built.ok) throw new FixStop(built.message);
  await saveFixDraft({ orgId, fixId, draft: built.draft });
}

async function runAgentFix({ orgId, finding, fixId, indexId, baseSha }: Work): Promise<void> {
  const within = deadline(AGENT_DEADLINE_MS, COULD_NOT_FINISH);
  const result = await within(runFixAgentLive({ orgId, finding, indexId, baseSha, abortSignal: AbortSignal.timeout(AGENT_ABORT_MS) }));
  const spent: FixSpend = { model: result.model, promptVersion: result.promptVersion, inputTokens: result.inputTokens, outputTokens: result.outputTokens, costUsd: result.costUsd };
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
