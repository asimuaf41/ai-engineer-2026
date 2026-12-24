// Runs ONE full audit of an indexed app (rules + the AI agents + live checks), exactly like the "Run audit" button, and prints the result.
//
//   pnpm --filter shipwright try:audit -- --app <appId>              run one audit
//   pnpm --filter shipwright try:audit -- --app <appId> --twice      start TWO audits at the same moment first: shows what the second click gets
//
// A local dev script. It uses the ADMIN client and spends real money (capped: $2.50 per audit, and each agent has its own cap).
// It refuses to run in production, and refuses a REMOTE Supabase project unless you add --allow-remote.
// It needs a READY code index of the app, ANTHROPIC_API_KEY (without it the agents are skipped: rules only) and the Supabase admin keys
// in the app's local env file. It WRITES to the database (a scan, findings, usage), like the real button does.
import { parseArgs } from "node:util";
import { AREAS } from "../src/lib/audit/catalog";
import { AuditAlreadyRunningError, startScan } from "../src/lib/audit/db";
import { runAudit } from "../src/lib/audit/run-audit";
import { latestReadyIndex } from "../src/lib/code-index/db";
import { getSupabasePublicConfig } from "../src/lib/env.client";
import { createAdminClient } from "../src/lib/supabase/admin";
import { printSupabaseHost } from "../src/lib/env-host";

printSupabaseHost();

function isLocalDatabase(): boolean {
  const url = getSupabasePublicConfig()?.url;
  if (!url) return false;
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

const pad = (value: string | number, width: number) => String(value).padEnd(width);

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") fail("Refusing to run: this is a local dev script that uses the admin client and spends money, and NODE_ENV is production.");
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const { values } = parseArgs({ args, options: { app: { type: "string" }, twice: { type: "boolean", default: false }, "allow-remote": { type: "boolean", default: false } } });
  const appId = values.app;
  if (!appId) fail("Missing --app <appId>. Example: pnpm --filter shipwright try:audit -- --app 00000000-0000-0000-0000-000000000000");
  if (!isLocalDatabase() && !values["allow-remote"]) fail("This would use the ADMIN key of a REMOTE Supabase project and spend real money. If that is what you want, add --allow-remote.");

  const admin = createAdminClient();
  const { data: app, error } = await admin.from("apps").select("org_id, repo_full_name").eq("id", appId).maybeSingle();
  if (error) fail(`Could not read the app (database code ${error.code ?? "unknown"}).`);
  if (!app) fail("No app with that id.");
  const orgId = app.org_id;
  const index = await latestReadyIndex({ orgId, appId });
  if (!index) fail('This app has no READY code index yet. Run "Index my code" first.');

  // The same call the button makes. With --twice two calls start at the same moment: the database lets exactly one in.
  const attempts = await Promise.allSettled(Array.from({ length: values.twice ? 2 : 1 }, () => startScan({ orgId, appId, indexId: index.id, agents: [...AREAS] })));
  let scanId: string | null = null;
  attempts.forEach((attempt, i) => {
    if (attempt.status === "fulfilled") {
      scanId = attempt.value;
      console.log(`click ${i + 1}: started scan ${attempt.value.slice(0, 8)}`);
    } else if (attempt.reason instanceof AuditAlreadyRunningError) {
      console.log(`click ${i + 1}: "${attempt.reason.message}" (the page shows this message; nothing was started)`);
    } else {
      console.log(`click ${i + 1}: failed (${attempt.reason instanceof Error ? attempt.reason.name : "unknown"})`);
    }
  });
  if (!scanId) fail("No scan was started.");

  console.log(`\nAuditing ${app.repo_full_name} at commit ${index.commitSha.slice(0, 7)}...\n`);
  const outcome = await runAudit({ orgId, appId, scanId, indexId: index.id, areas: [...AREAS] });

  console.log(`status:   ${outcome.status}${outcome.error ? ` (${outcome.error})` : ""}`);
  console.log(`score:    ${outcome.score}`);
  console.log(`findings: ${outcome.findings.length}`);
  for (const area of AREAS) {
    const mine = outcome.findings.filter((finding) => finding.area === area);
    console.log(`  ${pad(area, 12)} ${mine.length}  (${mine.filter((f) => f.detector === "rule").length} rule, ${mine.filter((f) => f.detector === "agent").length} agent)`);
  }
  console.log("\nagent        status     steps  tokens in/out   cached   cost       findings dropped");
  for (const agent of outcome.agents) {
    const u = agent.usage;
    console.log(
      `${pad(agent.area, 12)} ${pad(agent.status, 10)} ${pad(agent.steps, 6)} ${pad(`${u.inputTokens}/${u.outputTokens}`, 15)} ${pad(u.inputTokenDetails.cacheReadTokens, 8)} ${pad(`$${agent.costUsd}`, 10)} ${pad(agent.findings.length, 8)} ${agent.dropped}`,
    );
  }
  for (const area of outcome.skipped) console.log(`${pad(area, 12)} skipped`);
  // Live proof (Day 17), read back from the database: it also covers findings that only the live check found.
  const [scan, counted] = await Promise.all([
    admin.from("scans").select("live_status, live_message, live_ms").eq("org_id", orgId).eq("id", scanId).maybeSingle(),
    admin.from("findings").select("status, detector").eq("org_id", orgId).eq("app_id", appId).in("status", ["open", "proven", "fixing"]),
  ]);
  if (scan.error || counted.error) console.log("\n(could not read the live results back)");
  else {
    console.log(`\nopen findings now: ${counted.data.length}  (${counted.data.filter((f) => f.detector === "live").length} found only in the live database)`);
    console.log(`proven live:       ${counted.data.filter((f) => f.status === "proven").length}`);
    console.log(`live status:       ${scan.data?.live_status ?? "unknown"}${scan.data?.live_ms != null ? ` in ${scan.data.live_ms} ms` : ""}${scan.data?.live_message ? ` (${scan.data.live_message})` : ""}`);
  }

  console.log(`\ntotal cost: $${outcome.costUsd}`);
  console.log(`total time: ${outcome.ms} ms (${(outcome.ms / 1000).toFixed(1)} s)`);

  const rows = outcome.findings.slice(0, 40).map((f) => `${pad(f.rule_id, 30)} ${pad(f.severity, 8)} ${pad(f.detector, 6)} ${f.file_path}:${f.line}`);
  console.log(`\n${rows.length === 0 ? "(no findings)" : rows.join("\n")}${outcome.findings.length > rows.length ? `\n... and ${outcome.findings.length - rows.length} more` : ""}\n`);
}

main().catch((error: unknown) => {
  // Name and status only: never the message (it can carry request details).
  fail(`The run stopped: ${error instanceof Error ? error.name : "unknown error"}.`);
});
