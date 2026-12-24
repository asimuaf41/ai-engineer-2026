// Audit eval: compares the findings of ONE scan with the answer key (evals/audit/vibe-notes.expected.json) and prints recall,
// precision, false alarms and cost.
//
//   pnpm --filter shipwright eval:audit -- --app <appId>                 (the app's newest finished scan)
//   pnpm --filter shipwright eval:audit -- --app <appId> --scan <scanId>
//   pnpm --filter shipwright eval:audit -- --app <appId> --key evals/audit/other.expected.json
//
// A local dev script. It uses the ADMIN client (it reads any workspace's scan and the server-only agent cost columns), so it refuses to run
// in production. It only READS the database and calls no AI model, so running it costs nothing. "The findings of the scan" are the
// findings the scan saw (last_seen_scan_id = the scan), dismissed ones included: the eval measures detection, not triage.
// Limit: a later scan overwrites that stamp, so the numbers are exact for the app's NEWEST scan only (the script warns otherwise), and
// agent findings the AI did not repeat this time (they stay open, "missed_scans" goes up) are not counted for it.
// It writes evals/results/audit-<date>.json (git-ignored except baselines): ids, rule ids, paths, numbers. No code, no quotes.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { clean, formatReport, parseAnswerKey, scoreAudit, type EvalAgentRun, type EvalFinding } from "../src/lib/audit/eval-core";
import { createAdminClient } from "../src/lib/supabase/admin";
import { printSupabaseHost } from "../src/lib/env-host";

printSupabaseHost();

const PAGE_SIZE = 1000;
const MAX_PAGES = 20;
const DEFAULT_KEY = "evals/audit/vibe-notes.expected.json";
// Paths are relative to the APP folder (apps/shipwright), wherever the script is started from.
const APP_ROOT = path.resolve(import.meta.dirname, "..");

function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

function dbFail(what: string, error: { code?: string } | null): never {
  return fail(`Could not read ${what} (database code ${error?.code ?? "unknown"}).`);
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") fail("Refusing to run: this is a local dev script that uses the admin client, and NODE_ENV is production.");

  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const { values } = parseArgs({ args, options: { app: { type: "string" }, scan: { type: "string" }, key: { type: "string", default: DEFAULT_KEY } } });
  const appId = values.app;
  if (!appId) fail("Missing --app <appId>. Example: pnpm --filter shipwright eval:audit -- --app 00000000-0000-0000-0000-000000000000");

  let key: ReturnType<typeof parseAnswerKey>;
  try {
    key = parseAnswerKey(JSON.parse(readFileSync(path.resolve(APP_ROOT, values.key ?? DEFAULT_KEY), "utf8")));
  } catch (error) {
    fail(error instanceof SyntaxError ? "The answer key file is not valid JSON." : error instanceof Error ? error.message : "Could not read the answer key file.");
  }

  const admin = createAdminClient();
  const app = await admin.from("apps").select("id, repo_full_name").eq("id", appId).maybeSingle();
  if (app.error) dbFail("the app", app.error);
  if (!app.data) fail("No app with that id.");

  // The scan: the one asked for (it must belong to this app), else the newest one that finished well.
  const base = admin.from("scans").select("id, status, score, commit_sha, created_at, finished_at, error").eq("app_id", appId);
  const scanResult = values.scan
    ? await base.eq("id", values.scan).maybeSingle()
    : await base.eq("status", "succeeded").order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (scanResult.error) dbFail("the scan", scanResult.error);
  const scan = scanResult.data;
  if (!scan) fail(values.scan ? "No scan with that id for this app." : "This app has no finished audit yet. Run one first (the Audit page, or try:audit).");

  // Findings are saved per APP and stamped with the newest scan that saw them, so the numbers are exact only for the newest scan.
  const newest = await admin.from("scans").select("id, status").eq("app_id", appId).order("created_at", { ascending: false }).limit(1).maybeSingle();
  if (newest.error) dbFail("the newest scan", newest.error);
  const warnings: string[] = [];
  if (newest.data && newest.data.id !== scan.id) {
    warnings.push(
      newest.data.status === "succeeded"
        ? `This is NOT the newest scan of the app. A later scan (${newest.data.id.slice(0, 8)}) re-stamped the findings it saw again, so these numbers are too low for this scan.`
        : `A newer scan (${newest.data.id.slice(0, 8)}, status ${clean(newest.data.status)}) exists and may already have re-stamped some findings, so these numbers can be too low.`,
    );
  }

  const findings: EvalFinding[] = [];
  for (let page = 0; ; page += 1) {
    if (page >= MAX_PAGES) fail(`This scan has more than ${MAX_PAGES * PAGE_SIZE} findings: stopping, because a partial list would give wrong numbers.`);
    const result = await admin
      .from("findings")
      .select("rule_id, area, severity, detector, file_path, line, title")
      .eq("app_id", appId)
      .eq("last_seen_scan_id", scan.id)
      .order("id")
      .range(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
    if (result.error) dbFail("the findings", result.error);
    for (const row of result.data) {
      findings.push({ ruleId: row.rule_id, area: row.area, severity: row.severity, detector: row.detector === "rule" || row.detector === "agent" || row.detector === "live" ? row.detector : fail(`A finding has an unknown detector "${clean(String(row.detector))}".`), path: row.file_path, line: row.line, title: row.title });
    }
    if (result.data.length < PAGE_SIZE) break;
  }

  const runsResult = await admin
    .from("agent_runs")
    .select("agent, status, cost_usd, prompt_version, model, steps, input_tokens, output_tokens, findings_count, dropped_count")
    .eq("scan_id", scan.id)
    .order("agent");
  if (runsResult.error) dbFail("the agent runs", runsResult.error);
  const runs: EvalAgentRun[] = runsResult.data.map((row) => ({
    agent: row.agent,
    status: row.status,
    costUsd: Number(row.cost_usd),
    promptVersion: row.prompt_version,
    model: row.model,
    steps: row.steps,
    inputTokens: row.input_tokens,
    outputTokens: row.output_tokens,
    findingsCount: row.findings_count,
    droppedCount: row.dropped_count,
  }));

  const report = scoreAudit(key, findings, runs);
  console.log(`\nAudit eval of ${clean(app.data.repo_full_name)}`);
  for (const warning of warnings) console.log(`WARNING: ${warning}`);
  console.log(`scan ${scan.id} · status ${clean(scan.status)} · score ${scan.score ?? "-"} · commit ${scan.commit_sha ? scan.commit_sha.slice(0, 7) : "-"} · ${findings.length} findings\n`);
  console.log(formatReport(report));

  const stamp = new Date().toISOString().slice(0, 16).replace(":", "-"); // 2026-12-02T14-30 (UTC): two runs on one day never overwrite each other
  const file = path.join(APP_ROOT, "evals", "results", `audit-${stamp}.json`);
  mkdirSync(path.dirname(file), { recursive: true });
  const saved = { date: new Date().toISOString(), appId, scanId: scan.id, commit: scan.commit_sha, scanStatus: scan.status, score: scan.score, answerKey: values.key ?? DEFAULT_KEY, report };
  writeFileSync(file, `${JSON.stringify(saved, null, 2)}\n`);
  console.log(`\nSaved ${path.relative(APP_ROOT, file)}\n`);
}

main().catch((error: unknown) => {
  // Name and status only: never the message (it can carry request details).
  fail(`The eval stopped: ${error instanceof Error ? error.name : "unknown error"}.`);
});
