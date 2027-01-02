// Database helpers for audits (Day 16): start a scan, save findings, finish it, track each agent, and read the code index. Server only.
//
// All calls use the ADMIN client, so the database does not protect us here: EVERY helper takes the organization id and filters
// by it. The check "is this person a member?" is done earlier by the route (requireOrg).
// Writes go through the functions in the `server` schema (start_scan, save_findings, finish_scan). Errors carry only a database
// code, never code, quotes or text from a repo, and nothing here logs any.
import "server-only";
import type { Json } from "@repo/db";
import type { Area } from "@/lib/audit/catalog";
import { AUDIT_CHUNK_KINDS } from "@/lib/audit/kinds";
import type { Finding } from "@/lib/audit/schema";
import type { CodeFileRow } from "@/lib/code-index/db";
import { liveFindingRow } from "@/lib/live/live-finding";
import { createAdminClient } from "@/lib/supabase/admin";

const FINDINGS_PER_CALL = 100; // the database function accepts at most 200
const PAGE_SIZE = 1000; // the API returns at most 1,000 rows per request, so bigger reads go page by page
const MAX_FILES = 5000; // same cap as the index itself
export const MAX_AUDIT_CHUNKS = 8000;
const MAX_ERROR_LENGTH = 500; // the database checks this too
const FILE_KINDS = ["page", "route", "server_action", "component", "lib", "migration", "config", "test", "other"] as const;

export class AuditDbError extends Error {
  code: string;

  constructor(operation: string, code: string | undefined) {
    super(`Audit ${operation} failed (code ${code ?? "unknown"})`);
    this.name = "AuditDbError";
    this.code = code ?? "unknown";
  }
}

// SQLSTATE SWA01 from server.start_scan: this app already has a queued or running audit.
export class AuditAlreadyRunningError extends Error {
  constructor() {
    super("An audit is already running for this app.");
    this.name = "AuditAlreadyRunningError";
  }
}

export type AgentRunStatus = "queued" | "running" | "succeeded" | "failed" | "skipped";

export type AgentRunPatch = {
  status?: AgentRunStatus;
  steps?: number;
  inputTokens?: number;
  outputTokens?: number;
  cachedTokens?: number;
  costUsd?: number;
  findingsCount?: number;
  droppedCount?: number; // findings thrown away: bad shape or a citation that does not match the code
  model?: string;
  promptVersion?: string; // for example "security@1"
  error?: string; // plain English, safe to show to a member
  startedAt?: Date;
  finishedAt?: Date;
};

// One chunk as the audit agents read it (no vector, no ids).
export type AuditChunkRow = { path: string; symbol: string | null; startLine: number; endLine: number; content: string };

export type AuditInputs = {
  files: CodeFileRow[];
  chunksByPath: Map<string, AuditChunkRow[]>;
  filesTruncated: boolean; // true when the index had more than MAX_FILES files (the rest was left out)
  chunksTruncated: boolean; // true when the index had more than MAX_AUDIT_CHUNKS of these kinds (the rest was left out)
};

const db = () => createAdminClient();
const server = () => createAdminClient().schema("server");

function fail(operation: string, error: { code?: string } | null): never {
  console.warn(`[audit] ${operation} failed: code=${error?.code ?? "unknown"}`);
  throw new AuditDbError(operation, error?.code);
}

function batches<T>(items: T[], size: number): T[][] {
  const result: T[][] = [];
  for (let i = 0; i < items.length; i += size) result.push(items.slice(i, i + size));
  return result;
}

// Plain JSON out of anything made of strings, numbers, arrays and objects (drops `undefined`).
function toJson(value: unknown): Json {
  return JSON.parse(JSON.stringify(value));
}

function fileKind(value: string): CodeFileRow["kind"] {
  return FILE_KINDS.find((kind) => kind === value) ?? "other";
}

// Starts an audit of one app from one READY index. Returns the scan id.
export async function startScan(input: { orgId: string; appId: string; indexId: string; agents: Area[] }): Promise<string> {
  const { data, error } = await server().rpc("start_scan", {
    p_org_id: input.orgId,
    p_app_id: input.appId,
    p_index_id: input.indexId,
    p_agents: input.agents,
  });
  if (error?.code === "SWA01") throw new AuditAlreadyRunningError();
  if (error) fail("start", error);
  return data;
}

// Saves findings in batches of 100. Returns how many were saved. A batch is saved all or nothing; if a later batch fails,
// the earlier ones stay (saving is safe to repeat: the same fingerprint updates the same row).
export async function saveFindings(input: { orgId: string; appId: string; scanId: string; findings: Finding[] }): Promise<number> {
  let saved = 0;
  for (const batch of batches(input.findings, FINDINGS_PER_CALL)) {
    const { data, error } = await server().rpc("save_findings", {
      p_org_id: input.orgId,
      p_app_id: input.appId,
      p_scan_id: input.scanId,
      p_findings: toJson(batch),
    });
    if (error) fail("save findings", error);
    saved += data;
  }
  return saved;
}

// Closes the scan. Returns the score (0-100). The database closes findings of RULES that were not seen again, never findings
// of agents: an AI that did not mention a problem this time has not proven that it is fixed.
export async function finishScan(input: { orgId: string; scanId: string; status: "succeeded" | "failed"; error?: string }): Promise<number> {
  const { data, error } = await server().rpc("finish_scan", {
    p_org_id: input.orgId,
    p_scan_id: input.scanId,
    p_status: input.status,
    p_error: input.error?.slice(0, MAX_ERROR_LENGTH),
  });
  if (error) fail("finish", error);
  return data;
}

// The Langfuse trace of one agent's run (server only), so a slow or expensive audit can be opened in one click.
export async function setAgentTrace(input: { orgId: string; scanId: string; agent: Area; traceId: string }): Promise<void> {
  const { error } = await server().rpc("set_agent_trace", { p_org_id: input.orgId, p_scan_id: input.scanId, p_agent: input.agent, p_trace_id: input.traceId });
  if (error) fail("save the trace id", error);
}

// Updates one agent's row (live status for members, tokens and cost for the server).
export async function updateAgentRun(input: { orgId: string; scanId: string; agent: Area; patch: AgentRunPatch }): Promise<void> {
  const { patch } = input;
  const update = {
    ...(patch.status !== undefined && { status: patch.status }),
    ...(patch.steps !== undefined && { steps: patch.steps }),
    ...(patch.inputTokens !== undefined && { input_tokens: patch.inputTokens }),
    ...(patch.outputTokens !== undefined && { output_tokens: patch.outputTokens }),
    ...(patch.cachedTokens !== undefined && { cached_tokens: patch.cachedTokens }),
    ...(patch.costUsd !== undefined && { cost_usd: patch.costUsd }),
    ...(patch.findingsCount !== undefined && { findings_count: patch.findingsCount }),
    ...(patch.droppedCount !== undefined && { dropped_count: patch.droppedCount }),
    ...(patch.model !== undefined && { model: patch.model }),
    ...(patch.promptVersion !== undefined && { prompt_version: patch.promptVersion }),
    ...(patch.error !== undefined && { error: patch.error.slice(0, MAX_ERROR_LENGTH) }),
    ...(patch.startedAt !== undefined && { started_at: patch.startedAt.toISOString() }),
    ...(patch.finishedAt !== undefined && { finished_at: patch.finishedAt.toISOString() }),
  };
  if (Object.keys(update).length === 0) return;

  const { data, error } = await db()
    .from("agent_runs")
    .update(update)
    .eq("org_id", input.orgId)
    .eq("scan_id", input.scanId)
    .eq("agent", input.agent)
    .select("id");
  if (error) fail("update agent run", error);
  if (data.length === 0) throw new AuditDbError("update agent run", "not_found");
}

// One row in usage_events for the tokens one audit agent used (same table as the code index; `meta.purpose` tells them apart).
// Ids and short words only in `meta`: never code.
export async function recordAuditUsage(input: { orgId: string; appId: string; scanId: string; agent: Area; promptVersion: string; tokens: number; costUsd: number }): Promise<void> {
  const { error } = await db()
    .from("usage_events")
    .insert({
      org_id: input.orgId,
      app_id: input.appId,
      kind: "ai_tokens",
      quantity: input.tokens,
      cost_usd: input.costUsd,
      meta: { purpose: "audit", scanId: input.scanId, agent: input.agent, promptVersion: input.promptVersion },
    });
  if (error) fail("record usage", error);
}

// ───────────── Live proof (Day 17) ─────────────

export type ProofResult = "proven" | "not_reproduced" | "inconclusive";
export type ProofKind = "http_probe" | "sql_probe" | "playwright";
export type FindingStatusAfterProof = "open" | "proven" | "fixing" | "fixed" | "dismissed";

const FINDING_STATUSES: readonly FindingStatusAfterProof[] = ["open", "proven", "fixing", "fixed", "dismissed"];

// Saves (or replaces) the result of ONE live check for ONE finding and returns the finding's status afterwards. The database moves the
// status itself: proven turns "open" into "proven"; "not_reproduced" goes back to "open" only when no other check still proves it; a
// dismissed finding stays dismissed. `data` is a small summary (names, counts, status codes), never row values or keys; the database
// refuses more than 8 KB.
export async function saveProof(input: {
  orgId: string;
  findingId: string;
  checkId: string; // lower-case letters and underscores, for example "anon_read"
  kind: ProofKind;
  result: ProofResult;
  summary: string; // one plain sentence for the founder; the database keeps the first 500 characters
  data?: Record<string, unknown>;
}): Promise<FindingStatusAfterProof> {
  const { data, error } = await server().rpc("save_proof", {
    p_org_id: input.orgId,
    p_finding_id: input.findingId,
    p_check_id: input.checkId,
    p_kind: input.kind,
    p_result: input.result,
    p_summary: input.summary,
    p_data: toJson(input.data ?? {}),
  });
  if (error) fail("save proof", error);
  const status = FINDING_STATUSES.find((value) => value === data);
  if (!status) throw new AuditDbError("save proof", "unknown_status");
  return status;
}

// Did live checks run for this scan ("skipped", "ran" or "failed"), why, and how long did they take? `message` is one plain sentence
// from our own code. Only changes a scan of this organization.
export async function setLiveDetails(input: { orgId: string; scanId: string; status: "skipped" | "ran" | "failed"; message: string | null; ms: number }): Promise<void> {
  const { error } = await server().rpc("set_live_details", { p_org_id: input.orgId, p_scan_id: input.scanId, p_status: input.status, p_message: input.message ?? "", p_ms: Math.round(input.ms) });
  if (error) fail("set live status", error);
}

// The code map and the chunks of the kinds the agents read, from one index of this app. Reads page by page (the API returns
// at most 1,000 rows at a time). Chunks are ordered by path, then start line.
// `chunkKinds` narrows which files' chunks are read (the fix code needs only the migrations); the code map (`files`) is always complete.
export async function loadAuditInputs(input: { orgId: string; appId: string; indexId: string; chunkKinds?: readonly string[] }): Promise<AuditInputs> {
  const files: CodeFileRow[] = [];
  // One page past the cap, so we can tell "exactly MAX_FILES" from "more than MAX_FILES".
  for (let from = 0; from <= MAX_FILES; from += PAGE_SIZE) {
    const { data, error } = await db()
      .from("code_files")
      .select("path, language, kind, size_bytes, sha256, symbols, imports, env_vars, is_client, redactions")
      .eq("org_id", input.orgId)
      .eq("app_id", input.appId)
      .eq("index_id", input.indexId)
      .order("path")
      .range(from, from + PAGE_SIZE - 1);
    if (error) fail("load files", error);
    for (const row of data) {
      files.push({
        path: row.path,
        language: row.language,
        kind: fileKind(row.kind),
        sizeBytes: row.size_bytes,
        sha256: row.sha256,
        symbols: row.symbols,
        imports: row.imports,
        envVars: row.env_vars,
        isClient: row.is_client,
        redactions: row.redactions,
      });
    }
    if (data.length < PAGE_SIZE) break;
  }

  const filesTruncated = files.length > MAX_FILES;
  if (filesTruncated) files.length = MAX_FILES;

  const chunksByPath = new Map<string, AuditChunkRow[]>();
  let count = 0;
  let chunksTruncated = false;
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await db()
      .from("code_chunks")
      .select("path, symbol, start_line, end_line, content, code_files!inner(kind)")
      .eq("org_id", input.orgId)
      .eq("app_id", input.appId)
      .eq("index_id", input.indexId)
      .in("code_files.kind", [...(input.chunkKinds ?? AUDIT_CHUNK_KINDS)])
      .order("path")
      .order("start_line")
      .order("id")
      .range(from, from + PAGE_SIZE - 1);
    if (error) fail("load chunks", error);
    for (const row of data) {
      if (count >= MAX_AUDIT_CHUNKS) {
        chunksTruncated = true;
        break;
      }
      const chunk: AuditChunkRow = { path: row.path, symbol: row.symbol, startLine: row.start_line, endLine: row.end_line, content: row.content };
      const list = chunksByPath.get(row.path);
      if (list) list.push(chunk);
      else chunksByPath.set(row.path, [chunk]);
      count += 1;
    }
    if (chunksTruncated || data.length < PAGE_SIZE) break;
  }
  return { files, chunksByPath, filesTruncated, chunksTruncated };
}

// Lines `from`..`to` (1-based, inclusive) of one file, rebuilt from its chunks. Chunks overlap, so each line number is kept once.
// A line that is in no chunk is simply missing. `total` is the last line number any chunk reaches (null if the file has no chunks).
export async function readLines(input: {
  orgId: string;
  indexId: string;
  path: string;
  from: number;
  to: number;
}): Promise<{ lines: { n: number; text: string }[]; total: number | null }> {
  const from = Math.max(1, Math.floor(input.from));
  const to = Math.floor(input.to);

  const data: { start_line: number; end_line: number; content: string }[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = await db()
      .from("code_chunks")
      .select("start_line, end_line, content")
      .eq("org_id", input.orgId)
      .eq("index_id", input.indexId)
      .eq("path", input.path)
      .order("start_line")
      .order("id")
      .range(offset, offset + PAGE_SIZE - 1);
    if (page.error) fail("read lines", page.error);
    data.push(...page.data);
    if (page.data.length < PAGE_SIZE) break;
  }

  const byNumber = new Map<number, string>();
  let total: number | null = null;
  for (const chunk of data) {
    total = Math.max(total ?? 0, chunk.end_line);
    if (chunk.end_line < from || chunk.start_line > to) continue;
    const text = chunk.content.endsWith("\n") ? chunk.content.slice(0, -1) : chunk.content;
    text.split("\n").forEach((line, i) => {
      const n = chunk.start_line + i;
      if (n >= from && n <= to && n <= chunk.end_line && !byNumber.has(n)) byNumber.set(n, line);
    });
  }
  const lines = [...byNumber.entries()].sort((a, b) => a[0] - b[0]).map(([n, text]) => ({ n, text }));
  return { lines, total };
}

// ───────────── What the live checks read and write (Day 17) ─────────────

export type LiveAppRow = {
  id: string;
  orgId: string;
  supabaseProjectRef: string | null;
  publishableKey: string | null;
  liveChecksEnabled: boolean;
  productionUrl: string | null;
  siteVerifiedAt: string | null;
  siteVerifyToken: string;
};

export async function loadLiveApp(input: { orgId: string; appId: string }): Promise<LiveAppRow | null> {
  const { data, error } = await db()
    .from("apps")
    .select("id, org_id, supabase_project_ref, supabase_publishable_key, live_checks_enabled, production_url, site_verified_at, site_verify_token")
    .eq("org_id", input.orgId)
    .eq("id", input.appId)
    .maybeSingle();
  if (error) fail("read app", error);
  if (!data) return null;
  return {
    id: data.id,
    orgId: data.org_id,
    supabaseProjectRef: data.supabase_project_ref,
    publishableKey: data.supabase_publishable_key,
    liveChecksEnabled: data.live_checks_enabled,
    productionUrl: data.production_url,
    siteVerifiedAt: data.site_verified_at,
    siteVerifyToken: data.site_verify_token,
  };
}

// Marks the site verified ONLY if its address is still the one that was checked (it may have been changed during the check).
// Only the server can set this column (a database trigger undoes it for browsers). false = nothing matched.
export async function markSiteVerified(input: { orgId: string; appId: string; checkedUrl: string }): Promise<boolean> {
  const { data, error } = await db()
    .from("apps")
    .update({ site_verified_at: new Date().toISOString() })
    .eq("org_id", input.orgId)
    .eq("id", input.appId)
    .eq("production_url", input.checkedUrl)
    .select("id");
  if (error) fail("mark site verified", error);
  return data.length === 1;
}

// Every finding of the app (any status: a dismissed one still "names" its table).
export async function findingsForProof(input: { orgId: string; appId: string }): Promise<{ id: string; ruleId: string; symbol: string | null; status: string; detector: string }[]> {
  const rows: { id: string; ruleId: string; symbol: string | null; status: string; detector: string }[] = [];
  for (let from = 0; ; from += PAGE_SIZE) {
    const { data, error } = await db()
      .from("findings")
      .select("id, rule_id, symbol, status, detector")
      .eq("org_id", input.orgId)
      .eq("app_id", input.appId)
      .order("id")
      .range(from, from + PAGE_SIZE - 1);
    if (error) fail("read findings", error);
    rows.push(...data.map((row) => ({ id: row.id, ruleId: row.rule_id, symbol: row.symbol, status: row.status, detector: row.detector })));
    if (data.length < PAGE_SIZE) return rows;
  }
}

export async function isScanRunning(input: { orgId: string; appId: string; scanId: string }): Promise<boolean> {
  const { data, error } = await db().from("scans").select("id").eq("org_id", input.orgId).eq("app_id", input.appId).eq("id", input.scanId).eq("status", "running").maybeSingle();
  if (error) fail("read scan", error);
  return data !== null;
}

// A table that is open in the live database and that no code names. Saved like any finding (same fingerprint = same row), with detector
// "live" and no file. Only works while the scan is running (server.save_findings checks that). Returns the finding id.
export async function createLiveFinding(input: { orgId: string; appId: string; scanId: string; table: string }): Promise<string> {
  const finding = liveFindingRow(input.table);
  const { error } = await server().rpc("save_findings", { p_org_id: input.orgId, p_app_id: input.appId, p_scan_id: input.scanId, p_findings: toJson([finding]) });
  if (error) fail("save live finding", error);
  const saved = await db().from("findings").select("id").eq("org_id", input.orgId).eq("app_id", input.appId).eq("fingerprint", finding.fingerprint).single();
  if (saved.error) fail("read live finding", saved.error);
  return saved.data.id;
}

// One finding of THIS workspace, for "Re-check". Another workspace's id finds nothing.
export async function loadFindingForRecheck(input: { orgId: string; findingId: string }): Promise<{ appId: string; ruleId: string; symbol: string | null; status: string } | null> {
  const { data, error } = await db().from("findings").select("app_id, rule_id, symbol, status").eq("org_id", input.orgId).eq("id", input.findingId).maybeSingle();
  if (error) fail("read finding", error);
  return data ? { appId: data.app_id, ruleId: data.rule_id, symbol: data.symbol, status: data.status } : null;
}
