// Database helpers for fix pull requests (Day 18): one function for each function in the `server` schema. Server only.
//
// Same rules as src/lib/audit/db.ts: they use the ADMIN client, so the database does not protect us here. EVERY helper takes the
// organization id (the route checked membership earlier with requireOrg), and the database checks it again. A fix can be changed only
// through these functions. Errors carry only a database code, never a diff, code or text from a repo, and nothing here logs any.
import "server-only";
import type { Json } from "@repo/db";
import { z } from "zod";
import { quoteFromEvidence } from "@/lib/audit/view-model";
import { billingErrorFor } from "@/lib/billing/errors";
import { isLiveFix, patchCovers } from "@/lib/fix/plan";
import type { FixChecks, FixDraft, FixEdit, FixMethod, FixNote, FixStatus } from "@/lib/fix/types";
import { createAdminClient } from "@/lib/supabase/admin";

const MAX_ERROR_LENGTH = 500; // the database checks this too

export class FixDbError extends Error {
  code: string;

  constructor(operation: string, code: string | undefined) {
    super(`Fix ${operation} failed (code ${code ?? "unknown"})`);
    this.name = "FixDbError";
    this.code = code ?? "unknown";
  }
}

// SQLSTATE SWF01: a fix for this finding is already active (queued, in review, approved or opened).
export class FixAlreadyActiveError extends Error {
  constructor() {
    super("A fix is already in progress");
    this.name = "FixAlreadyActiveError";
  }
}

// SQLSTATE SWF02: the diff is not the one the person approved (its hash changed), so it must be reviewed again.
export class FixChangedError extends Error {
  constructor() {
    super("This fix changed. Please review it again.");
    this.name = "FixChangedError";
  }
}

// SQLSTATE SWF03: the patch is frozen once it is shown to a person; nobody can change it any more.
export class FixLockedError extends Error {
  constructor() {
    super("This fix is locked.");
    this.name = "FixLockedError";
  }
}

// SQLSTATE SWF04: the pull request is being opened right now, so the fix can't be discarded yet.
export class FixOpeningError extends Error {
  constructor() {
    super("We tried to open the pull request less than a minute ago. Wait a minute, then discard it.");
    this.name = "FixOpeningError";
  }
}

// SQLSTATE 42501 from start_fix, approve_fix or discard_fix: only owners and admins may do these (the database checks the role itself).
export class FixForbiddenError extends Error {
  constructor() {
    super("Only owners and admins can do this.");
    this.name = "FixForbiddenError";
  }
}

// The one place that turns a database code into an error with a plain message, so every button in the app shows the same text.
// A fix that is in the wrong state (for example approving one that is not waiting) fails with a plain database error (P0001): that is a
// FixDbError, not one of the typed errors. 42501 is a role message only for the three operations that check the role; anywhere else it
// means a missing grant and must not tell a member they lack a role.
const ROLE_CHECKED = new Set(["start", "approve", "discard"]);

function mapFixError(operation: string, error: { code?: string }): Error {
  // Plan gate (SWB01) and billing faults: one shared mapping, so a fix and an audit say the same thing.
  const billing = billingErrorFor("fix", error.code);
  if (billing) return billing;
  switch (error.code) {
    case "SWF01":
      return new FixAlreadyActiveError();
    case "SWF02":
      return new FixChangedError();
    case "SWF03":
      return new FixLockedError();
    case "SWF04":
      return new FixOpeningError();
    case "42501":
      if (ROLE_CHECKED.has(operation)) return new FixForbiddenError();
      return new FixDbError(operation, error.code);
    default:
      return new FixDbError(operation, error.code);
  }
}

const server = () => createAdminClient().schema("server");

// Plain JSON out of anything made of strings, numbers, arrays and objects (drops `undefined`).
function toJson(value: unknown): Json {
  return JSON.parse(JSON.stringify(value));
}

// Starts a fix for one open or proven finding and returns the fix id. Owners and admins only. A fix stuck in "generating" for 10
// minutes is failed first, so a crashed run never blocks a new one.
export async function startFix(input: { orgId: string; findingId: string; method: FixMethod; userId: string }): Promise<string> {
  // The gated door: it checks the app's plan first (SWB01 = needs a Fix Pack or Guardian), then does what start_fix does.
  const { data, error } = await server().rpc("gated_start_fix", {
    p_org_id: input.orgId,
    p_finding_id: input.findingId,
    p_method: input.method,
    p_user_id: input.userId,
  });
  if (error) throw mapFixError("start", error);
  return data;
}

// Saves the finished patch and moves the fix to "awaiting_approval". Returns the SHA-256 of the diff, computed by the DATABASE, so the
// hash always matches the diff the founder will see. Only works while the fix is "generating"; any other state is a FixDbError.
export async function saveFixDraft(input: { orgId: string; fixId: string; draft: FixDraft }): Promise<string> {
  const { draft } = input;
  const { data, error } = await server().rpc("save_fix_draft", {
    p_org_id: input.orgId,
    p_fix_id: input.fixId,
    p_draft: toJson({
      base_sha: draft.baseSha,
      edits: draft.edits,
      diff: draft.diff,
      files_changed: draft.filesChanged,
      lines_added: draft.linesAdded,
      lines_removed: draft.linesRemoved,
      note: draft.note,
      risk: draft.risk,
      checks: draft.checks,
      model: draft.model,
      prompt_version: draft.promptVersion,
      input_tokens: draft.inputTokens,
      output_tokens: draft.outputTokens,
      cost_usd: draft.costUsd,
    }),
  });
  if (error) throw mapFixError("save draft", error);
  return data;
}

export type FixSpend = { model: string; promptVersion: string; inputTokens: number; outputTokens: number; costUsd: number };

// Ends a fix that could not be made. `error` is one plain sentence a member can read (cut to 500 characters). "stale" means the repo
// moved on after the patch was made.
// `spent` is what an AI run cost even though it made no patch, so our costs stay complete. Members can't read those columns.
export async function failFix(input: { orgId: string; fixId: string; error: string; status?: "failed" | "stale"; spent?: FixSpend }): Promise<void> {
  const { error } = await server().rpc("fail_fix", {
    p_org_id: input.orgId,
    p_fix_id: input.fixId,
    p_error: input.error.slice(0, MAX_ERROR_LENGTH),
    p_status: input.status,
    p_model: input.spent?.model,
    p_prompt_version: input.spent?.promptVersion,
    p_input_tokens: input.spent?.inputTokens,
    p_output_tokens: input.spent?.outputTokens,
    p_cost_usd: input.spent?.costUsd,
  });
  if (error) throw mapFixError("fail", error);
}

// Approves exactly the diff the person saw: `patchSha256` is the hash on their page. A different hash is FixChangedError. Owners and
// admins only.
export async function approveFix(input: { orgId: string; fixId: string; userId: string; patchSha256: string }): Promise<void> {
  const { error } = await server().rpc("approve_fix", {
    p_org_id: input.orgId,
    p_fix_id: input.fixId,
    p_user_id: input.userId,
    p_patch_sha256: input.patchSha256,
  });
  if (error) throw mapFixError("approve", error);
}

// Says "we are about to write to GitHub for this fix", so it can't be discarded in the next minute. Only an approved fix.
export async function claimFixForPr(input: { orgId: string; fixId: string }): Promise<void> {
  const { error } = await server().rpc("claim_fix_for_pr", { p_org_id: input.orgId, p_fix_id: input.fixId });
  if (error) throw mapFixError("claim", error);
}

// Records the branch and the pull request after GitHub opened it. Safe to repeat with the same PR number.
export async function markFixOpened(input: { orgId: string; fixId: string; branch: string; prNumber: number; prUrl: string }): Promise<void> {
  const { error } = await server().rpc("mark_fix_opened", {
    p_org_id: input.orgId,
    p_fix_id: input.fixId,
    p_branch: input.branch,
    p_pr_number: input.prNumber,
    p_pr_url: input.prUrl,
  });
  if (error) throw mapFixError("mark opened", error);
}

// Copies what GitHub says about the pull request ("opened", "merged" or "closed"). It never marks the finding "fixed": only a re-scan
// that no longer sees the problem does that.
export async function setFixPrState(input: { orgId: string; fixId: string; state: "opened" | "merged" | "closed" }): Promise<void> {
  const { error } = await server().rpc("set_fix_pr_state", { p_org_id: input.orgId, p_fix_id: input.fixId, p_state: input.state });
  if (error) throw mapFixError("set pr state", error);
}

// Throws a fix away. Owners and admins only.
export async function discardFix(input: { orgId: string; fixId: string; userId: string }): Promise<void> {
  const { error } = await server().rpc("discard_fix", { p_org_id: input.orgId, p_fix_id: input.fixId, p_user_id: input.userId });
  if (error) throw mapFixError("discard", error);
}

// ───────────── What makeFix reads (all filtered by the organization) ─────────────

export type FixFinding = {
  id: string;
  appId: string;
  ruleId: string;
  symbol: string | null;
  path: string | null;
  status: string;
  fingerprint: string;
  // What the AI is told about it (the template recipes don't need these).
  title: string;
  summary: string;
  fixHint: string | null;
  startLine: number | null;
  endLine: number | null;
  quote: string | null;
  proof: string | null;
};

// One finding of THIS workspace. Another workspace's id finds nothing.
export async function loadFindingForFix(input: { orgId: string; findingId: string }): Promise<FixFinding | null> {
  const { data, error } = await createAdminClient()
    .from("findings")
    .select("id, app_id, rule_id, symbol, file_path, status, fingerprint, title, summary, fix_hint, line, end_line, evidence(kind, data, check_id, result, summary)")
    .eq("org_id", input.orgId)
    .eq("id", input.findingId)
    .maybeSingle();
  if (error) throw new FixDbError("read finding", error.code);
  if (!data) return null;
  const code = data.evidence.find((item) => item.kind === "static");
  const live = data.evidence.filter((item) => item.check_id && item.result).map((item) => `${item.result}: ${item.summary ?? ""}`.trim());
  return {
    id: data.id,
    appId: data.app_id,
    ruleId: data.rule_id,
    symbol: data.symbol,
    path: data.file_path,
    status: data.status,
    fingerprint: data.fingerprint,
    title: data.title,
    summary: data.summary,
    fixHint: data.fix_hint,
    startLine: data.line,
    endLine: data.end_line,
    quote: code ? quoteFromEvidence(code.data) : null,
    proof: live.length > 0 ? live.join("\n") : null,
  };
}

// The newest fix of a finding, whatever happened to it. Decides whether a template rule may now go to the AI.
export async function findNewestFix(input: { orgId: string; findingId: string }): Promise<{ method: string; error: string | null } | null> {
  const { data, error } = await createAdminClient()
    .from("fix_prs")
    .select("method, error")
    .eq("org_id", input.orgId)
    .eq("finding_id", input.findingId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new FixDbError("read newest fix", error.code);
  return data;
}

export type FixBase = { scanId: string; indexId: string; commitSha: string | null };

// The newest audit that finished and read a code index. A fix is made from the code of THAT commit, so what the founder reviews is what
// the audit saw.
export async function loadFixBase(input: { orgId: string; appId: string }): Promise<FixBase | null> {
  const { data, error } = await createAdminClient()
    .from("scans")
    .select("id, index_id, commit_sha")
    .eq("org_id", input.orgId)
    .eq("app_id", input.appId)
    .eq("status", "succeeded")
    .not("index_id", "is", null)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new FixDbError("read scan", error.code);
  return data?.index_id ? { scanId: data.id, indexId: data.index_id, commitSha: data.commit_sha } : null;
}

// The fix that is already active for a finding (SWF01 means there is one), so the person can be taken to it.
export async function findActiveFix(input: { orgId: string; findingId: string }): Promise<{ id: string; status: FixStatus; createdAt: string } | null> {
  const { data, error } = await createAdminClient()
    .from("fix_prs")
    .select("id, status, created_at")
    .eq("org_id", input.orgId)
    .eq("finding_id", input.findingId)
    .in("status", ["generating", "awaiting_approval", "approved", "opened"])
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new FixDbError("read active fix", error.code);
  return data ? { id: data.id, status: data.status as FixStatus, createdAt: data.created_at } : null;
}

// The GitHub App installation for one app: the workspace's active connection, if the app belongs to that workspace. Else null.
// Same rule as the "Index my code" button.
export async function loadGithubInstallation(input: { orgId: string; appId: string }): Promise<number | null> {
  const db = createAdminClient();
  const app = await db.from("apps").select("id").eq("id", input.appId).eq("org_id", input.orgId).maybeSingle();
  if (app.error) throw new FixDbError("read app", app.error.code);
  if (!app.data) return null;
  const { data, error } = await db.from("connections").select("external_id, status").eq("org_id", input.orgId).eq("provider", "github_app").maybeSingle();
  if (error) throw new FixDbError("read connection", error.code);
  const installationId = Number(data?.external_id);
  return data && data.status === "active" && Number.isSafeInteger(installationId) ? installationId : null;
}

// The newest live fix of any finding of this rule in this app whose patch also covers this one (for rules where one patch fixes many).
export async function findActiveFixForRule(input: { orgId: string; appId: string; ruleId: string; symbol: string | null }): Promise<{ id: string; status: FixStatus } | null> {
  const { data, error } = await createAdminClient()
    .from("fix_prs")
    .select("id, status, created_at, diff, findings!inner(rule_id)")
    .eq("org_id", input.orgId)
    .eq("app_id", input.appId)
    .eq("findings.rule_id", input.ruleId)
    .in("status", ["generating", "awaiting_approval", "approved", "opened"])
    .order("created_at", { ascending: false })
    .limit(20);
  if (error) throw new FixDbError("read active fix", error.code);
  const live = data.find((row) => isLiveFix({ status: row.status, createdAt: row.created_at }, Date.now()) && patchCovers(input.symbol, row.diff));
  return live ? { id: live.id, status: live.status as FixStatus } : null;
}

// ───────────── What opening a pull request reads ─────────────

const Edits = z.array(z.object({ path: z.string(), kind: z.enum(["replace", "create"]), find: z.string().optional(), replace: z.string() })).min(1).max(4);
const Note = z.object({
  whatWasWrong: z.string(),
  whatWeChanged: z.string(),
  risk: z.string(),
  howToTest: z.array(z.string()),
  howToUndo: z.string(),
  setupSteps: z.array(z.string()),
  undoSql: z.string().optional(),
});
const Checks = z.object({ applies: z.boolean(), parses: z.boolean(), ruleRerun: z.enum(["gone", "still_there", "n/a"]), flags: z.array(z.string()) });

export type FixForPr = {
  appId: string;
  fix: {
    id: string;
    status: FixStatus;
    repoFullName: string | null;
    baseSha: string | null;
    edits: FixEdit[];
    patchSha256: string | null;
    note: FixNote | null;
    checks: FixChecks | null;
    prNumber: number | null;
    prUrl: string | null;
  };
  finding: { title: string; ruleId: string; path: string | null; line: number | null; proof: { summary: string; at: string } | null };
};

// One fix of THIS workspace with its finding. Edits that can't be read come back empty, and an empty patch is never opened.
export async function loadFixForPr(input: { orgId: string; fixId: string }): Promise<FixForPr | null> {
  const { data, error } = await createAdminClient()
    .from("fix_prs")
    .select("id, app_id, status, repo_full_name, base_sha, edits, patch_sha256, note, checks, pr_number, pr_url, findings!inner(title, rule_id, file_path, line, evidence(result, summary, captured_at))")
    .eq("org_id", input.orgId)
    .eq("id", input.fixId)
    .maybeSingle();
  if (error) throw new FixDbError("read fix", error.code);
  if (!data) return null;
  const proven = data.findings.evidence.filter((item) => item.result === "proven").sort((a, b) => b.captured_at.localeCompare(a.captured_at))[0];
  const edits = Edits.safeParse(data.edits);
  const note = Note.safeParse(data.note);
  const checks = Checks.safeParse(data.checks);
  return {
    appId: data.app_id,
    fix: {
      id: data.id,
      status: data.status as FixStatus,
      repoFullName: data.repo_full_name,
      baseSha: data.base_sha,
      edits: edits.success ? edits.data : [],
      patchSha256: data.patch_sha256,
      note: note.success ? note.data : null,
      checks: checks.success ? checks.data : null,
      prNumber: data.pr_number,
      prUrl: data.pr_url,
    },
    finding: {
      title: data.findings.title,
      ruleId: data.findings.rule_id,
      path: data.findings.file_path,
      line: data.findings.line,
      proof: proven ? { summary: proven.summary, at: proven.captured_at } : null,
    },
  };
}

// ───────────── What the workflows read (Day 19, part 4) ─────────────

export type FixToMake = { fixId: string; appId: string; findingId: string; method: FixMethod; status: FixStatus };

// One fix of THIS workspace, with what the workflow needs to make it. null = not a fix of this workspace.
export async function loadFixToMake(input: { orgId: string; fixId: string }): Promise<FixToMake | null> {
  const { data, error } = await createAdminClient().from("fix_prs").select("id, app_id, finding_id, method, status").eq("org_id", input.orgId).eq("id", input.fixId).maybeSingle();
  if (error) throw new FixDbError("read fix", error.code);
  if (!data) return null;
  return { fixId: data.id, appId: data.app_id, findingId: data.finding_id, method: data.method as FixMethod, status: data.status as FixStatus };
}

// Where a fix stands now. The workflows use it to stay safe when they run twice. null = not a fix of this workspace.
export async function readFixStatus(input: { orgId: string; fixId: string }): Promise<FixStatus | null> {
  const { data, error } = await createAdminClient().from("fix_prs").select("status").eq("org_id", input.orgId).eq("id", input.fixId).maybeSingle();
  if (error) throw new FixDbError("read status", error.code);
  return data ? (data.status as FixStatus) : null;
}

// One row in usage_events for ONE AI attempt of a fix, also a failed one: it was paid for. Ids and short words only in `meta`.
export async function recordFixUsage(input: { orgId: string; appId: string; fixId: string; promptVersion: string; tokens: number; costUsd: number }): Promise<void> {
  const { error } = await createAdminClient()
    .from("usage_events")
    .insert({
      org_id: input.orgId,
      app_id: input.appId,
      kind: "ai_tokens",
      quantity: input.tokens,
      cost_usd: input.costUsd,
      meta: { purpose: "fix", fixId: input.fixId, promptVersion: input.promptVersion },
    });
  if (error) throw new FixDbError("record usage", error.code);
}
