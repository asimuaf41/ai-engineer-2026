// The audit eval (Day 22): audits the golden repos, scores each audit, saves every result, stops at the budget and compares
// the run with the baseline.
//
//   pnpm eval:audit --mode rules                              free: the rules on the fixtures
//   pnpm eval:audit --mode full --repeats 1 --budget 1        real audits of the 3 golden apps (spends AI money)
//   --models security=haiku,rls=sonnet   --repos promptly   --label "<text>"   --baseline   --allow-remote
//
// Exit: 0 gate passed, 1 gate failed, 2 could not run. Full mode audits only apps of workspaces listed in internal_orgs, so it
// never touches a customer's app and its cost stays out of the cost report. It prints ids, rule ids, paths and numbers only.
import { execFileSync } from "node:child_process";
import { isAuditAIConfigured } from "../../src/env";
import { AUDIT_MODELS } from "../../src/lib/ai/audit-models-core";
import { SPECIALISTS } from "../../src/lib/audit/agents/specialists";
import { AREAS } from "../../src/lib/audit/catalog";
import { clean } from "../../src/lib/audit/eval-core";
import { finishScan, startScan } from "../../src/lib/audit/db";
import { runAudit } from "../../src/lib/audit/run-audit";
import { latestReadyIndex } from "../../src/lib/code-index/db";
import { getSupabasePublicConfig } from "../../src/lib/env.client";
import { printSupabaseHost } from "../../src/lib/env-host";
import { flushTraces } from "../../src/lib/observability/flush";
import { startTracingFromEnv } from "../../src/lib/observability/start";
import { createAdminClient } from "../../src/lib/supabase/admin";
import { fixtureRuleFindings } from "./fixtures";
import { GoldenSetError, loadGoldenSet, type GoldenRepo } from "./golden";
import { areaTable, caseRows,exitCodeFor, formatRun, parseOptions, refusal, UsageError, type AgentCost, type CaseRow, type Gate, type Options, type Summary } from "./run-core";
import { scoreAudit, type ScoredFinding } from "./score";

const MAX_FINDINGS = 1000;

// "Could not run": always exit 2.
class Stop extends Error {}

type Target = { repo: GoldenRepo; app: { orgId: string; appId: string; indexId: string } | null };

const admin = () => createAdminClient();
const server = () => admin().schema("server");
const dbStop = (what: string, error: { code?: string }) => new Stop(`Could not ${what} (database code ${error.code ?? "unknown"}).`);

// What has to be closed if the run is interrupted.
let openRun: string | null = null;
let openScan: { orgId: string; scanId: string } | null = null;
// A scan being created right now: it has no id yet, but it must still be closed after Ctrl+C.
let startingScan: Promise<unknown> | null = null;
let stopping = false;

const closeScan = (scan: { orgId: string; scanId: string }) =>
  finishScan({ ...scan, status: "failed", error: "The eval run was stopped." }).catch(() => console.error(`Scan ${scan.scanId} could not be closed.`));

async function closeOpen(status: "failed" | "canceled", reason: string): Promise<void> {
  await startingScan?.catch(() => console.error("The scan being started failed."));
  const scan = openScan;
  const run = openRun;
  openScan = null;
  openRun = null;
  if (scan) await closeScan(scan);
  if (run) {
    const { error } = await server().rpc("finish_eval_run", { p_run_id: run, p_status: status, p_error: reason });
    if (error) console.error(`The eval run could not be closed (database code ${error.code ?? "unknown"}).`);
  }
}

// Full mode: the one internal app of each golden repo, with a ready index. Checked for ALL repos before anything starts.
async function findApps(repos: GoldenRepo[]): Promise<Target[]> {
  const internal = await admin().from("internal_orgs").select("org_id");
  if (internal.error) throw dbStop("read internal_orgs (is the Day 22 migration pushed to this database?)", internal.error);
  const orgIds = internal.data.map((row) => row.org_id);
  if (orgIds.length === 0) throw new Stop("No workspace is marked internal. Add your golden-set workspace to internal_orgs (supabase/seed-internal.sql).");

  const targets: Target[] = [];
  for (const repo of repos) {
    const apps = await admin().from("apps").select("id, org_id").eq("repo_full_name", repo.github).in("org_id", orgIds);
    if (apps.error) throw dbStop("read the apps", apps.error);
    const [app, ...others] = apps.data;
    if (!app) throw new Stop(`${repo.github} is not connected in any internal workspace.`);
    if (others.length > 0) throw new Stop(`${repo.github} is connected in ${apps.data.length} internal workspaces. Keep it in one.`);
    const index = await latestReadyIndex({ orgId: app.org_id, appId: app.id });
    if (!index) throw new Stop(`${repo.github} has no ready code index. Run "Index my code" on it first.`);
    targets.push({ repo, app: { orgId: app.org_id, appId: app.id, indexId: index.id } });
  }
  return targets;
}

async function readFindings(appId: string, scanId: string): Promise<ScoredFinding[]> {
  const { data, error } = await admin().from("findings").select("rule_id, severity, detector, file_path").eq("app_id", appId).eq("last_seen_scan_id", scanId).limit(MAX_FINDINGS);
  if (error) throw dbStop("read the findings", error);
  if (data.length >= MAX_FINDINGS) throw new Stop(`A scan has ${MAX_FINDINGS} findings or more: a partial list would give wrong numbers.`);
  // Live findings are left out: the key only speaks about what the code says.
  return data.flatMap((row) => (row.detector === "rule" || row.detector === "agent" ? [{ ruleId: row.rule_id, path: row.file_path ?? "(no file)", detector: row.detector, severity: row.severity }] : []));
}

async function readAgents(scanId: string): Promise<AgentCost[]> {
  const { data, error } = await admin().from("agent_runs").select("agent, status, cost_usd, dropped_count, started_at, finished_at").eq("scan_id", scanId);
  if (error) throw dbStop("read the agent runs", error);
  return data.map((row) => ({
    agent: row.agent,
    status: row.status,
    costUsd: Number(row.cost_usd),
    dropped: row.dropped_count,
    durationMs: row.started_at && row.finished_at ? Math.max(0, Date.parse(row.finished_at) - Date.parse(row.started_at)) : 0,
  }));
}

// One repo, one attempt. `ok` = the audit and every agent finished.
async function auditOnce(target: Target, attempt: number, options: Options, runId: string): Promise<{ rows: CaseRow[]; ok: boolean }> {
  const { repo, app } = target;
  if (!app) {
    const started = Date.now();
    const scores = scoreAudit(repo.key, fixtureRuleFindings(repo.repo));
    return { rows: caseRows({ repo: repo.repo, attempt, scores, agents: [], notes: [], rulesOnly: true, rulesMs: Date.now() - started }), ok: true };
  }

  let findings: ScoredFinding[] = [];
  let agents: AgentCost[] = [];
  let failed = false;
  let scanId: string | null = null;
  try {
    if (stopping) throw new Stop("Stopped by hand.");
    const starting = startScan({ orgId: app.orgId, appId: app.appId, indexId: app.indexId, agents: [...AREAS] }).then((id) => {
      openScan = { orgId: app.orgId, scanId: id };
      return id;
    });
    startingScan = starting;
    scanId = await starting;
    const outcome = await runAudit({ orgId: app.orgId, appId: app.appId, scanId, indexId: app.indexId, areas: [...AREAS] }, { modelByArea: options.models, telemetry: { isEval: true, evalRunId: runId } });
    openScan = null;
    failed = outcome.status !== "succeeded";
  } catch (error) {
    console.error(`${repo.repo}: the audit could not run (${error instanceof Error ? error.name : "unknown"}).`);
    failed = true;
    if (openScan) await closeScan(openScan);
    openScan = null;
  }
  // Whatever was saved is scored, also after a failure: the rule findings are saved first, and the money is on agent_runs.
  if (scanId) [findings, agents] = await Promise.all([readFindings(app.appId, scanId), readAgents(scanId)]);
  const rows = caseRows({ repo: repo.repo, attempt, scores: scoreAudit(repo.key, findings), agents, notes: failed ? ["audit failed"] : [], rulesOnly: false, rulesMs: 0 });
  return { rows, ok: !failed && agents.every((agent) => agent.status === "succeeded") };
}

// Saving is safe to repeat (an upsert), so one retry. Returns the money the run has spent so far.
async function saveCase(runId: string, row: CaseRow): Promise<number> {
  for (let attempt = 1; ; attempt += 1) {
    const { data, error } = await server().rpc("save_eval_case", { p_run_id: runId, p_case: row });
    if (!error) return Number(data);
    if (attempt === 2) throw dbStop("save a result", error);
  }
}

function gitSha(): string | null {
  try {
    return execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8" }).trim();
  } catch {
    return null;
  }
}

async function main(): Promise<number> {
  printSupabaseHost();
  const golden = loadGoldenSet();
  const options = parseOptions(process.argv.slice(2), golden.repos.map((repo) => repo.repo));
  const refused = refusal({ nodeEnv: process.env.NODE_ENV, databaseUrl: getSupabasePublicConfig()?.url, allowRemote: options.allowRemote });
  if (refused) throw new Stop(refused);
  const full = options.mode === "full";
  // Without a key the agents are skipped, and the run would look like a very bad model.
  if (full && !isAuditAIConfigured()) throw new Stop("A full run needs ANTHROPIC_API_KEY.");

  const repos = golden.repos.filter((repo) => options.repos.includes(repo.repo));
  const targets: Target[] = full ? await findApps(repos) : repos.map((repo) => ({ repo, app: null }));

  const started = await server().rpc("start_eval_run", {
    p_run: {
      label: options.label,
      mode: full ? "full" : "rules_only",
      models: full ? Object.fromEntries(AREAS.map((area) => [area, AUDIT_MODELS[options.models[area]].id])) : {},
      prompt_versions: full ? Object.fromEntries(AREAS.map((area) => [area, SPECIALISTS[area].prompt.version])) : {},
      golden_version: golden.version,
      git_sha: gitSha(),
      repeats: options.repeats,
      budget_usd: options.budgetUsd,
    },
  });
  if (started.error?.code === "SWE03") throw new Stop("Another eval is running. Wait for it (a crashed one is closed after 2 hours).");
  if (started.error) throw dbStop("start the eval run", started.error);
  const runId = started.data;
  openRun = runId;
  // instrumentation.ts does not run in a script, so the runner starts tracing itself.
  if (full) startTracingFromEnv();
  console.log(`eval run ${runId} · golden ${golden.version} · ${options.mode} · budget $${options.budgetUsd}${full ? " (checked after each audit, so one audit can go over it)" : ""}`);

  const plan = targets.flatMap((target) => Array.from({ length: options.repeats }, (_, i) => ({ target, attempt: i + 1 })));
  let spent = 0;
  let failedAudits = 0;
  const saved: CaseRow[] = [];
  for (const [index, { target, attempt }] of plan.entries()) {
    console.log(`[${index + 1}/${plan.length}] ${target.repo.repo}, attempt ${attempt}`);
    const { rows, ok } = await auditOnce(target, attempt, options, runId);
    if (!ok) failedAudits += 1;
    for (const row of rows) spent = await saveCase(runId, row);
    saved.push(...rows);
    for (const line of rows.flatMap((row) => row.details)) console.log(`    ${clean(line)}`);
    if (spent >= options.budgetUsd && index + 1 < plan.length) {
      const reason = `Budget used up after ${index + 1} audits`;
      await closeOpen("canceled", reason);
      console.error(`\n${reason} ($${spent} of $${options.budgetUsd}). The run is canceled.`);
      return 2;
    }
  }

  const broken = failedAudits > 0 ? `${failedAudits} of ${plan.length} audits had a failure` : null;
  const finished = await server().rpc("finish_eval_run", { p_run_id: runId, p_status: broken ? "failed" : "succeeded", ...(broken ? { p_error: broken } : {}) });
  if (finished.error) throw dbStop("finish the eval run", finished.error);
  openRun = null;

  const [summary, gate] = await Promise.all([server().rpc("eval_summary", { p_run_id: runId }), server().rpc("eval_gate", { p_run_id: runId })]);
  if (summary.error) throw dbStop("read the summary", summary.error);
  if (gate.error) throw dbStop("read the gate", gate.error);
  const result = gate.data as Gate;
  console.log(`\n${areaTable(saved, options.models)}`);
  console.log(`\n${formatRun(summary.data as Summary, result)}`);
  if (broken) throw new Stop(`${broken}, so the run is saved as failed. Fix the cause and run it again.`);

  if (options.baseline) {
    if (!result.pass) {
      console.log("\nNot set as baseline: the gate failed.");
      return exitCodeFor(result);
    }
    const set = await server().rpc("set_eval_baseline", { p_run_id: runId });
    if (set.error) throw dbStop("set the baseline", set.error);
    console.log("\nBaseline set.");
  }
  return exitCodeFor(result);
}

// "on", not "once": a second Ctrl+C must not kill the process half way through closing.
process.on("SIGINT", () => {
  if (stopping) return;
  stopping = true;
  console.error("\nStopping: closing the run...");
  void closeOpen("canceled", "Stopped by hand (Ctrl+C).").finally(() => process.exit(2));
});

main().then(
  async (code) => {
    await flushTraces();
    if (!stopping) process.exit(code);
  },
  async (error: unknown) => {
    if (stopping) return; // the Ctrl+C handler is closing and will exit
    // Our own messages are safe to print; anything else gets its name only (a message can carry request details).
    console.error(`\n${error instanceof Stop || error instanceof UsageError || error instanceof GoldenSetError ? error.message : `The eval stopped: ${error instanceof Error ? error.name : "unknown error"}.`}`);
    await closeOpen("failed", "The runner stopped with an error.");
    await flushTraces();
    process.exit(2);
  },
);
