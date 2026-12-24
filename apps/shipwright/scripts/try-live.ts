// Runs the live checks of ONE app against the local sandbox and prints every proof.
//
//   pnpm --filter shipwright try:live -- --app <appId> [--public-key <the sandbox's publishable key>]
//
// A local dev script. It refuses: production, a Shipwright database that is not on this computer, and any app that is not the sandbox
// app (SHIPWRIGHT_SANDBOX_APP_ID), so it can never probe a hosted project. It only SELECTs from the sandbox's catalog and sends HEAD
// requests; it saves proof into YOUR local Shipwright. --public-key exists because the settings card that stores the key comes later;
// the key is used for this run only and is never printed.
import { parseArgs } from "node:util";
import { env, isProduction } from "../src/env";
import { proveFindings } from "../src/lib/live/prove";
import { getSupabasePublicConfig } from "../src/lib/env.client";
import { createAdminClient } from "../src/lib/supabase/admin";
import { printSupabaseHost } from "../src/lib/env-host";

printSupabaseHost();

function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

function isLocalDatabase(): boolean {
  const url = getSupabasePublicConfig()?.url;
  if (!url) return false;
  try {
    return ["127.0.0.1", "localhost", "[::1]"].includes(new URL(url).hostname);
  } catch {
    return false;
  }
}

const clean = (text: string) => text.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ");

async function main(): Promise<void> {
  if (isProduction()) fail("Refusing to run: this is a local dev script, and NODE_ENV is production.");
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const { values } = parseArgs({ args, options: { app: { type: "string" }, "public-key": { type: "string" } } });
  const appId = values.app;
  if (!appId) fail("Missing --app <appId>.");
  if (!isLocalDatabase()) fail("Refusing to run: Shipwright's database is not on this computer.");
  if (!env.SHIPWRIGHT_SANDBOX_APP_ID || appId !== env.SHIPWRIGHT_SANDBOX_APP_ID) fail("Refusing to run: this app is not SHIPWRIGHT_SANDBOX_APP_ID. This script only checks the local sandbox.");

  const app = await createAdminClient().from("apps").select("org_id").eq("id", appId).maybeSingle();
  if (app.error) fail(`Could not read the app (database code ${app.error.code ?? "unknown"}).`);
  if (!app.data) fail("No app with that id in your local Shipwright.");

  const result = await proveFindings({ orgId: app.data.org_id, appId, ...(values["public-key"] ? { publicKeyOverride: values["public-key"] } : {}) });

  const rows = result.rows.map((row) => [row.ruleId, clean(row.symbol), row.checkId, row.result, clean(row.summary)]);
  const header = ["rule", "symbol", "check", "result", "summary"];
  const widths = header.slice(0, 4).map((title, i) => Math.max(title.length, ...rows.map((row) => (row[i] ?? "").length)));
  const line = (cells: string[]) => `${cells.slice(0, 4).map((cell, i) => cell.padEnd(widths[i] ?? 0)).join(" | ")} | ${cells[4] ?? ""}`;
  console.log(`\n${line(header)}`);
  console.log(line(widths.map((w) => "-".repeat(w)).concat("-------")));
  for (const row of rows) console.log(line(row));
  if (rows.length === 0) console.log("(nothing checked)");
  console.log(
    `\nmode=${result.mode} checked=${result.checked} proven=${result.proven} notReproduced=${result.notReproduced} inconclusive=${result.inconclusive} liveOnly=${result.liveOnly} ms=${result.ms}${result.message ? `\n${result.message}` : ""}\n`,
  );
}

main().catch((error: unknown) => {
  // Name only: a message can carry details of the database.
  fail(`The run stopped: ${error instanceof Error ? error.name : "unknown error"}.`);
});
