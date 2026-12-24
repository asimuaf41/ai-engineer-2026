// Database helpers for durable runs (Day 19): one function for each function in the `server` schema. Server only.
//
// Same rules as src/lib/fix/db.ts: they use the ADMIN client, so the database does not protect us here. EVERY helper takes the
// organization id (the route checked membership earlier with requireOrg), and the database checks it again. Errors carry only a
// database code, never text from a repo, and nothing here logs any.
import "server-only";
import type { Json } from "@repo/db";
import { z } from "zod";
import { AuditAlreadyRunningError } from "@/lib/audit/db";
import { billingErrorFor } from "@/lib/billing/errors";
import type { RunKind, StepDef, StepResult, StepUpdate } from "@/lib/runs/types";
import { createAdminClient } from "@/lib/supabase/admin";

export class RunDbError extends Error {
  code: string;

  constructor(operation: string, code: string | undefined) {
    super(`Run ${operation} failed (code ${code ?? "unknown"})`);
    this.name = "RunDbError";
    this.code = code ?? "unknown";
  }
}

// SQLSTATE SWD01: ANOTHER workflow run already owns this scan (a duplicate event). The workflow must stop quietly and NOT retry:
// the other run is doing the work.
export class DuplicateRunError extends Error {
  constructor() {
    super("Another run already owns this one.");
    this.name = "DuplicateRunError";
  }
}

// SQLSTATE 42501 from cancel_scan: only members of the org may stop its audits (the database checks it).
export class RunForbiddenError extends Error {
  constructor() {
    super("You can't do this.");
    this.name = "RunForbiddenError";
  }
}

// The one place that turns a database code into an error. 42501 is a "you can't" message only for the operation that checks
// membership; anywhere else it means a missing grant and must not tell a member they lack a role.
const MEMBER_CHECKED = new Set(["cancel"]);

function mapRunError(operation: string, error: { code?: string }): Error {
  // Plan gate (SWB01, SWB02) and billing faults: one shared mapping, so a fix and an audit say the same thing.
  const billing = billingErrorFor("audit", error.code);
  if (billing) return billing;
  switch (error.code) {
    case "SWA01":
      return new AuditAlreadyRunningError();
    case "SWD01":
      return new DuplicateRunError();
    case "42501":
      if (MEMBER_CHECKED.has(operation)) return new RunForbiddenError();
      return new RunDbError(operation, error.code);
    default:
      return new RunDbError(operation, error.code);
  }
}

const server = () => createAdminClient().schema("server");

const MAX_ERROR_LENGTH = 500; // the database cuts it too

// Plain JSON out of anything made of strings, numbers, arrays and objects (drops `undefined`).
function toJson(value: unknown): Json {
  return JSON.parse(JSON.stringify(value));
}

const StepResultSchema = z.enum(["ok", "ignored", "stop"]);
const ScanStatusSchema = z.enum(["queued", "running", "succeeded", "failed", "canceled"]);
const SweepSchema = z.object({ scans: z.number().int(), fixes: z.number().int() });

// Starts an audit as "queued", with its step list, and returns the scan id. The workflow claims it next (claimScan). An app with an
// active audit is AuditAlreadyRunningError; one with no heartbeat for 20 minutes is failed first, so a dead run never blocks the app.
export async function queueScan(input: {
  orgId: string;
  appId: string;
  indexId: string;
  steps: StepDef[];
  agents?: string[];
  kind?: string;
  trigger?: string;
}): Promise<string> {
  // The gated door: it checks the plan and the audit limit first (SWB01, SWB02), then does what queue_scan does.
  const { data, error } = await server().rpc("gated_queue_scan", {
    p_org_id: input.orgId,
    p_app_id: input.appId,
    p_index_id: input.indexId,
    p_steps: toJson(input.steps),
    p_agents: input.agents,
    p_kind: input.kind,
    p_trigger: input.trigger,
  });
  if (error) throw mapRunError("queue", error);
  return data;
}

// The workflow's first step: queued -> running. Safe to repeat for the SAME run id. Returns the scan's status:
// "running" means go on; "canceled", "failed" or "succeeded" mean stop quietly. A different run id owning the scan is
// DuplicateRunError (stop, do not retry).
export async function claimScan(input: { orgId: string; scanId: string; runId: string }): Promise<z.infer<typeof ScanStatusSchema>> {
  const { data, error } = await server().rpc("claim_scan", { p_org_id: input.orgId, p_scan_id: input.scanId, p_run_id: input.runId });
  if (error) throw mapRunError("claim", error);
  return ScanStatusSchema.parse(data);
}

// Adds the step list of a fix (scans get theirs in queueScan). Safe to repeat. Returns how many steps were new.
export async function addRunSteps(input: { orgId: string; fixId: string; steps: StepDef[] }): Promise<number> {
  const { data, error } = await server().rpc("add_run_steps", { p_org_id: input.orgId, p_fix_id: input.fixId, p_steps: toJson(input.steps) });
  if (error) throw mapRunError("add steps", error);
  return data;
}

// Moves one step. `detail` is plain English (cut to 300 characters by the database). Returns "stop" when the scan or fix is no
// longer active: the workflow must stop at once. "ignored" means the step was already final.
export async function setRunStep(input: {
  orgId: string;
  kind: RunKind;
  runId: string; // the scan id or the fix id
  step: string;
  status: StepUpdate;
  detail?: string;
}): Promise<StepResult> {
  const { data, error } = await server().rpc("set_run_step", {
    p_org_id: input.orgId,
    p_kind: input.kind,
    p_run_id: input.runId,
    p_step: input.step,
    p_status: input.status,
    p_detail: input.detail,
  });
  if (error) throw mapRunError("set step", error);
  return StepResultSchema.parse(data);
}

export type AgentUsage = {
  steps: number;
  inputTokens: number;
  outputTokens: number;
  cachedTokens: number;
  costUsd: number;
  model: string;
  promptVersion: string;
};

// Adds ONE attempt's tokens and cost to the agent's row (a retry costs money twice, and the budget must see both).
// Returns the agent's total cost so far.
export async function recordAgentAttempt(input: { orgId: string; scanId: string; agent: string; usage: AgentUsage }): Promise<number> {
  const { usage } = input;
  const { data, error } = await server().rpc("record_agent_attempt", {
    p_org_id: input.orgId,
    p_scan_id: input.scanId,
    p_agent: input.agent,
    p_usage: toJson({
      steps: usage.steps,
      input_tokens: usage.inputTokens,
      output_tokens: usage.outputTokens,
      cached_tokens: usage.cachedTokens,
      cost_usd: usage.costUsd,
      model: usage.model,
      prompt_version: usage.promptVersion,
    }),
  });
  if (error) throw mapRunError("record attempt", error);
  return Number(data);
}

// Adds the cost of ONE model step to the agent's row, the moment the step ends, and returns the TOTAL spent on the whole scan (all agents).
// This is how the five parallel reviews share one budget: each one sees what the others have spent. Never a negative cost (the database refuses).
export async function addAgentCost(input: { orgId: string; scanId: string; agent: string; costUsd: number }): Promise<number> {
  const { data, error } = await server().rpc("add_agent_cost", { p_org_id: input.orgId, p_scan_id: input.scanId, p_agent: input.agent, p_cost_usd: input.costUsd });
  if (error) throw mapRunError("add cost", error);
  return Number(data);
}

// How many times a step has STARTED (set_run_step 'running' adds one each time). The workflow decides "retry or give up" from this,
// not from the SDK's counter, so the rule is the same however the steps are retried. 0 = never started.
export async function readStepAttempt(input: { orgId: string; scanId: string; step: string }): Promise<number> {
  const { data, error } = await createAdminClient().from("run_steps").select("attempt").eq("org_id", input.orgId).eq("scan_id", input.scanId).eq("step", input.step).maybeSingle();
  if (error) throw mapRunError("read step", error);
  return data?.attempt ?? 0;
}

// The same for a step of a FIX (make-fix and open-pr).
export async function readFixStepAttempt(input: { orgId: string; fixId: string; step: string }): Promise<number> {
  const { data, error } = await createAdminClient().from("run_steps").select("attempt").eq("org_id", input.orgId).eq("fix_id", input.fixId).eq("step", input.step).maybeSingle();
  if (error) throw mapRunError("read step", error);
  return data?.attempt ?? 0;
}

// All AI money spent on one scan so far, every attempt included. The workflow checks it before each agent (budget).
export async function scanCost(input: { orgId: string; scanId: string }): Promise<number> {
  const { data, error } = await server().rpc("scan_cost", { p_org_id: input.orgId, p_scan_id: input.scanId });
  if (error) throw mapRunError("cost", error);
  return Number(data);
}

// A member stops an audit. It is canceled at once, so late steps can't write. Returns true if it stopped an active scan, false if it
// was already over (safe to repeat). Someone who is not a member gets RunForbiddenError.
export async function cancelScan(input: { orgId: string; scanId: string; userId: string }): Promise<boolean> {
  const { data, error } = await server().rpc("cancel_scan", { p_org_id: input.orgId, p_scan_id: input.scanId, p_user_id: input.userId });
  if (error) throw mapRunError("cancel", error);
  return data;
}

// The workflow's last word when every retry failed. `error` is one plain sentence a member can read (cut to 500 characters).
// Returns false if the scan was already over (safe to repeat).
export async function failScan(input: { orgId: string; scanId: string; error: string }): Promise<boolean> {
  const { data, error } = await server().rpc("fail_scan", {
    p_org_id: input.orgId,
    p_scan_id: input.scanId,
    p_error: input.error.slice(0, MAX_ERROR_LENGTH),
  });
  if (error) throw mapRunError("fail", error);
  return data;
}

// The cron job's call: fails scans and fixes that lost their workflow. Returns how many of each.
export async function sweepStuckRuns(): Promise<{ scans: number; fixes: number }> {
  const { data, error } = await server().rpc("sweep_stuck_runs");
  if (error) throw mapRunError("sweep", error);
  return SweepSchema.parse(data);
}

// What the workflow needs to know about a scan before it starts: its index, its app and where it stands. null = not a scan of this org.
export async function readScan(input: { orgId: string; scanId: string }): Promise<{ appId: string; indexId: string | null; status: z.infer<typeof ScanStatusSchema>; score: number | null } | null> {
  const { data, error } = await createAdminClient()
    .from("scans")
    .select("app_id, index_id, status, score")
    .eq("org_id", input.orgId)
    .eq("id", input.scanId)
    .maybeSingle();
  if (error) throw mapRunError("read scan", error);
  if (!data) return null;
  return { appId: data.app_id, indexId: data.index_id, status: ScanStatusSchema.parse(data.status), score: data.score };
}

// Where each agent of a scan stands (the finish step needs it: an audit where no AI agent succeeded is a failed audit).
export async function agentRunStatuses(input: { orgId: string; scanId: string }): Promise<{ agent: string; status: string }[]> {
  const { data, error } = await createAdminClient().from("agent_runs").select("agent, status").eq("org_id", input.orgId).eq("scan_id", input.scanId);
  if (error) throw mapRunError("read agents", error);
  return data;
}
