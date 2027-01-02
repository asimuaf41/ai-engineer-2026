// Runs ONE audit agent on an indexed app, once, with the real model, and prints what it found.
//
//   pnpm --filter shipwright try:agent -- --app <appId> --agent security     (or rls | performance | ai_cost)
//
// A local dev script. It uses the ADMIN client (it reads the app's index for any workspace) and it spends real money (Haiku by default,
// capped by the agent's own limits). It refuses to run in production, and it refuses to use a REMOTE Supabase project unless you add
// --allow-remote (tsx does not set NODE_ENV, so that check alone would never fire). It only READS the database: nothing is saved.
// It needs: a READY code index of the app, ANTHROPIC_API_KEY and the Supabase admin keys in apps/shipwright/.env.local.
import { parseArgs } from "node:util";
import { isAuditAIConfigured } from "../src/env";
import { AUDIT_MODELS, auditModelKeyFor } from "../src/lib/ai/models";
import { runSpecialistLive } from "../src/lib/audit/agents/live";
import { SPECIALISTS } from "../src/lib/audit/agents/specialists";
import { AREAS, type Area } from "../src/lib/audit/catalog";
import { loadAuditInputs } from "../src/lib/audit/db";
import { runRules } from "../src/lib/audit/rules";
import { latestReadyIndex } from "../src/lib/code-index/db";
import { getSupabasePublicConfig } from "../src/lib/env.client";
import { createAdminClient } from "../src/lib/supabase/admin";
import { printSupabaseHost } from "../src/lib/env-host";

printSupabaseHost();

function isArea(value: string): value is Area {
  return (AREAS as readonly string[]).includes(value);
}

// Text the model wrote is shaped by the repo it read: no control characters or terminal escape codes on the screen.
const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");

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

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") fail("Refusing to run: this is a local dev script that uses the admin client and spends money, and NODE_ENV is production.");

  // pnpm may pass the "--" of "pnpm run x -- --app ..." on to the script: ignore it.
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const { values } = parseArgs({ args, options: { app: { type: "string" }, agent: { type: "string", default: "security" }, "allow-remote": { type: "boolean", default: false } } });
  if (!values.app) fail("Missing --app <appId>. Example: pnpm --filter shipwright try:agent -- --app 00000000-0000-0000-0000-000000000000 --agent security");
  const agent = values.agent ?? "security";
  if (!isArea(agent)) fail(`Unknown agent "${agent}". Use one of: ${AREAS.join(", ")}.`);
  const config = SPECIALISTS[agent];
  if (!isLocalDatabase() && !values["allow-remote"]) {
    fail("This would use the ADMIN key of a REMOTE Supabase project and spend real money. If that is what you want, add --allow-remote.");
  }
  if (!isAuditAIConfigured()) fail("ANTHROPIC_API_KEY is not set. Add it to apps/shipwright/.env.local (never print it).");

  const admin = createAdminClient();
  const { data: app, error } = await admin.from("apps").select("org_id").eq("id", values.app).maybeSingle();
  if (error) fail(`Could not read the app (database code ${error.code ?? "unknown"}).`);
  if (!app) fail("No app with that id.");
  const orgId = app.org_id;

  const index = await latestReadyIndex({ orgId, appId: values.app });
  if (!index) fail("This app has no READY code index yet. Run \"Index my code\" first.");

  const { files, chunksByPath, filesTruncated, chunksTruncated } = await loadAuditInputs({ orgId, appId: values.app, indexId: index.id });
  const ruleFindings = runRules({ files, chunksByPath });
  console.log(`\nApp indexed at commit ${index.commitSha.slice(0, 7)}: ${files.length} files, ${[...chunksByPath.values()].reduce((sum, c) => sum + c.length, 0)} chunks${filesTruncated || chunksTruncated ? " (TRUNCATED)" : ""}, ${ruleFindings.length} rule findings.`);
  console.log(`Running the ${agent} agent on ${AUDIT_MODELS[auditModelKeyFor(agent)].id} (limits: ${JSON.stringify(config.limits)})...\n`);

  const started = Date.now();
  const result = await runSpecialistLive(
    config,
    { orgId, appId: values.app, indexId: index.id, files, chunksByPath, ruleFindings },
  );
  const ms = Date.now() - started;

  const rows = result.findings.map((f) => [f.rule_id, f.severity, clean(`${f.file_path}:${f.line}`), clean(f.title)]);
  const widths = [0, 1, 2].map((column) => Math.max(...rows.map((row) => (row[column] ?? "").length), ["rule id", "severity", "path:line"][column]?.length ?? 0));
  const line = (cells: string[]) => `${(cells[0] ?? "").padEnd(widths[0] ?? 0)} | ${(cells[1] ?? "").padEnd(widths[1] ?? 0)} | ${(cells[2] ?? "").padEnd(widths[2] ?? 0)} | ${cells[3] ?? ""}`;
  console.log(line(["rule id", "severity", "path:line", "title"]));
  console.log(line(["-".repeat(widths[0] ?? 0), "-".repeat(widths[1] ?? 0), "-".repeat(widths[2] ?? 0), "-----"]));
  for (const row of rows) console.log(line(row));
  if (rows.length === 0) console.log("(no findings)");

  console.log(`\nstatus:            ${result.status}${result.error ? ` (${clean(result.error)})` : ""}`);
  console.log(`steps:             ${result.steps}`);
  console.log(`findings:          ${result.findings.length} (dropped ${result.dropped})`);
  console.log(`tokens in / out:   ${result.usage.inputTokens} / ${result.usage.outputTokens}`);
  console.log(`cached tokens:     ${result.usage.inputTokenDetails.cacheReadTokens} read, ${result.usage.inputTokenDetails.cacheWriteTokens} written`);
  console.log(`cost:              $${result.costUsd}`);
  console.log(`time:              ${ms} ms`);
  console.log(`injectionNoticed:  ${result.injectionNoticed}`);
  console.log(`prompt / model:    ${result.promptVersion} / ${result.model} (${auditModelKeyFor(agent)})`);
  if (result.summary) console.log(`\nsummary: ${clean(result.summary)}`);
  console.log("");
}

main().catch((error: unknown) => {
  // Name and status only: never the message (it can carry request details).
  const status = (error as { statusCode?: unknown }).statusCode;
  fail(`The run stopped: ${error instanceof Error ? error.name : "unknown error"}${typeof status === "number" ? ` (http ${status})` : ""}.`);
});
