// Makes ONE fix, exactly like the "Make a fix" button, and prints the result: status, checks, the note and the diff.
//
//   pnpm --filter shipwright try:fix -- --finding <findingId>                   uses the database (the finding, its audit and code index)
//   pnpm --filter shipwright try:fix -- --offline rls.disabled --symbol profiles  no database: the Vibe Notes demo repo from the test fixtures
//
// With --finding it WRITES one row to fix_prs (like the button) and uses the ADMIN client. It acts as an owner or admin of the finding's
// workspace. It refuses to run in production, and refuses a REMOTE Supabase project unless you add --allow-remote. It never calls a GitHub
// write API and never changes your repo: a fix only becomes a pull request after a person approves it (a later step).
//   pnpm --filter shipwright try:fix -- --offline webhook.no_signature --ai      the AI fixer on the demo repo: REAL Claude calls
//
// --offline reads only files in this repo and writes nothing. It costs nothing unless you add --ai (at most $0.40 a run; it needs
// ANTHROPIC_API_KEY, and the model is SHIPWRIGHT_FIX_MODEL). With --finding, a rule without a template also runs the AI.
import { readFileSync } from "node:fs";
import { parseArgs } from "node:util";
import { runRules } from "../src/lib/audit/rules/index";
import { fingerprint } from "../src/lib/audit/schema";
import { demoRepo } from "../src/lib/fix/agent/demo-repo";
import type { FixAgentFinding } from "../src/lib/fix/agent/prompt";
import { migrations } from "../src/lib/audit/rules/test-inputs";
import { buildFix } from "../src/lib/fix/build-fix";
import type { FixChecks, FixNote } from "../src/lib/fix/types";
import { printSupabaseHost } from "../src/lib/env-host";

printSupabaseHost();

// The database modules check the server keys as soon as they load, so they are imported only for --finding: --offline needs no keys.
async function isLocalDatabase(): Promise<boolean> {
  const { getSupabasePublicConfig } = await import("../src/lib/env.client");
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

type Shown = { status: string; error?: string | null; risk?: string | null; checks?: FixChecks | null; note?: FixNote | null; diff?: string | null; stats?: string };

function show(result: Shown): void {
  console.log(`status:   ${result.status}${result.error ? ` (${result.error})` : ""}`);
  if (result.risk) console.log(`risk:     ${result.risk}`);
  if (result.stats) console.log(`size:     ${result.stats}`);
  const c = result.checks;
  if (c) {
    console.log("checks:");
    console.log(`  applies cleanly:   ${c.applies ? "yes" : "NO"}`);
    console.log(`  code still parses: ${c.parses ? "yes" : "NO"}`);
    console.log(`  problem gone:      ${c.ruleRerun === "gone" ? "yes (the rule ran again on the patched files)" : c.ruleRerun === "n/a" ? "n/a (checked by a human only)" : "NO, still there"}`);
    console.log(`  flags:             ${c.flags.length === 0 ? "none" : c.flags.join(" | ")}`);
  }
  const n = result.note;
  if (n) {
    console.log("\nnote:");
    console.log(`  What was wrong:   ${n.whatWasWrong}`);
    console.log(`  What we changed:  ${n.whatWeChanged}`);
    console.log(`  Risk:             ${n.risk}`);
    console.log(`  Before you merge: ${n.setupSteps.join(" | ") || "nothing"}`);
    console.log(`  How to test:      ${n.howToTest.map((step, i) => `${i + 1}) ${step}`).join(" ")}`);
    console.log(`  How to undo:      ${n.howToUndo}`);
    if (n.undoSql) console.log(`  Undo SQL:\n${n.undoSql.trimEnd().replace(/^/gm, "    ")}`);
  }
  if (result.diff) console.log(`\ndiff:\n${result.diff}`);
}

async function offline(ruleId: string, symbol: string | undefined): Promise<void> {
  const init = readFileSync(new URL("../src/lib/audit/rules/__fixtures__/vibe-notes/supabase/migrations/20261101000000_init.sql.txt", import.meta.url), "utf8");
  const inputs = migrations({ "20261101000000_init.sql": init });
  const found = runRules(inputs).find((finding) => finding.rule_id === ruleId && (symbol === undefined || finding.symbol === symbol));
  if (!found) fail(`The rules found no ${ruleId}${symbol ? ` on "${symbol}"` : ""} in the Vibe Notes demo repo.`);
  console.log(`Finding: ${found.rule_id} · ${found.symbol ?? ""} · ${found.file_path}:${found.line}  (Vibe Notes demo, offline)\n`);
  const built = await buildFix({
    finding: { ruleId: found.rule_id, symbol: found.symbol ?? null, path: found.file_path, fingerprint: found.fingerprint },
    migrations: inputs,
    knownEnvVars: new Set(),
    existingPaths: new Set(["supabase/migrations/20261101000000_init.sql"]),
    baseSha: "0".repeat(40),
    now: new Date(),
    readOriginals: async () => new Map(),
  });
  if (!built.ok) return show({ status: "failed", error: built.message });
  const { draft } = built;
  show({ status: "awaiting_approval", risk: draft.risk, checks: draft.checks, note: draft.note, diff: draft.diff, stats: `${draft.filesChanged} file, +${draft.linesAdded} -${draft.linesRemoved} lines` });
}

const WEBHOOK = "src/app/api/stripe/webhook/route.ts";
type OfflineFinding = FixAgentFinding & { fingerprint: string };

// What the AI audit would report for the webhook. Written here by hand, because only the rules run offline.
function webhookFinding(text: string): OfflineFinding {
  const lines = text.split("\n");
  return {
    ruleId: "webhook.no_signature",
    title: "Anyone can pretend to be your payment provider",
    summary: "The payment webhook trusts any request that reaches it. Anyone could send a fake paid event and get the paid plan for free.",
    path: WEBHOOK,
    startLine: lines.findIndex((row) => row.includes("export async function POST")) + 1,
    endLine: lines.length,
    fixHint: "Check the Stripe signature header against the webhook secret before trusting the body.",
    quote: lines.find((row) => row.includes("await req.json()"))?.trim() ?? null,
    proof: null,
    fingerprint: fingerprint({ ruleId: "webhook.no_signature", path: WEBHOOK, symbol: "POST" }),
  };
}

// The same agent as the button, with the demo repo in place of GitHub and the database. It saves nothing.
async function offlineAI(ruleId: string): Promise<void> {
  const repo = demoRepo();
  let about: OfflineFinding;
  if (ruleId === "webhook.no_signature") about = webhookFinding(repo.texts[WEBHOOK] ?? "");
  else {
    const found = runRules(repo.rules).find((finding) => finding.rule_id === ruleId);
    if (!found) fail(`The rules found no ${ruleId} in the Vibe Notes demo repo.`);
    const quote = found.evidence.data.quote;
    about = { ruleId, title: found.title, summary: found.summary, path: found.file_path, startLine: found.line, endLine: found.end_line, fixHint: found.fix_hint, quote: typeof quote === "string" ? quote : null, proof: null, fingerprint: found.fingerprint };
  }

  const { isAuditAIConfigured } = await import("../src/env");
  if (!isAuditAIConfigured()) fail("ANTHROPIC_API_KEY is not set.");
  const { fixCostOf, fixModel, fixProviderOptions, FIX_MODEL } = await import("../src/lib/ai/models");
  const { runFixAgent } = await import("../src/lib/fix/agent/run-fix-agent");

  console.log(`Finding: ${about.ruleId} · ${about.path}:${about.startLine}  (Vibe Notes demo, offline, real AI: ${FIX_MODEL.id})\n`);
  const result = await runFixAgent(about, { model: fixModel(), modelId: FIX_MODEL.id, providerOptions: fixProviderOptions(), costOf: fixCostOf, repo, resolves: [about.fingerprint] });
  console.log(`\nprompt:   ${result.promptVersion}\nsteps:    ${result.steps}\ntokens:   ${result.inputTokens} in, ${result.outputTokens} out\ncost:     $${result.costUsd.toFixed(4)}`);
  if (result.status !== "fixed") return show({ status: result.status === "gave_up" ? "failed (the AI gave up)" : "failed", error: result.message });
  const { fix } = result;
  show({ status: "awaiting_approval", risk: fix.risk, checks: fix.checks, note: fix.note, diff: fix.diff, stats: `${fix.stats.filesChanged} file, +${fix.stats.linesAdded} -${fix.stats.linesRemoved} lines` });
}

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") fail("Refusing to run: this is a local dev script that uses the admin client, and NODE_ENV is production.");
  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const { values } = parseArgs({ args, options: { finding: { type: "string" }, offline: { type: "string" }, symbol: { type: "string" }, ai: { type: "boolean", default: false }, "allow-remote": { type: "boolean", default: false } } });

  if (values.offline) return values.ai ? offlineAI(values.offline) : offline(values.offline, values.symbol);
  if (!values.finding) fail("Missing --finding <findingId> (or --offline <ruleId> --symbol <name>).");
  if (!(await isLocalDatabase()) && !values["allow-remote"]) fail("This would use the ADMIN key of a REMOTE Supabase project. If that is what you want, add --allow-remote.");

  const { createAdminClient } = await import("../src/lib/supabase/admin");
  const admin = createAdminClient();
  const row = await admin.from("findings").select("org_id, rule_id, symbol, file_path, status").eq("id", values.finding).maybeSingle();
  if (row.error) fail(`Could not read the finding (database code ${row.error.code ?? "unknown"}).`);
  if (!row.data) fail("No finding with that id.");
  const orgId = row.data.org_id;
  console.log(`Finding: ${row.data.rule_id} · ${row.data.symbol ?? ""} · ${row.data.file_path ?? ""}  (status ${row.data.status})\n`);

  // Who clicks: an owner or admin of that workspace (the database checks the role again).
  const member = await admin.from("org_members").select("user_id").eq("org_id", orgId).in("role", ["owner", "admin"]).limit(1).maybeSingle();
  if (member.error || !member.data) fail("This workspace has no owner or admin to act as.");

  // Loaded only here: the offline mode needs no GitHub code.
  const { makeFix } = await import("../src/lib/fix/make-fix");
  const made = await makeFix({ orgId, findingId: values.finding, userId: member.data.user_id });
  if (made.existing) console.log("(a fix for this finding was already active: showing that one)\n");
  const fix = await admin.from("fix_prs").select("status, error, risk, checks, note, diff, files_changed, lines_added, lines_removed").eq("org_id", orgId).eq("id", made.fixId).single();
  if (fix.error) fail(`Could not read the fix back (database code ${fix.error.code ?? "unknown"}).`);
  show({
    status: fix.data.status,
    error: fix.data.error,
    risk: fix.data.risk,
    checks: fix.data.checks as FixChecks | null,
    note: fix.data.note as FixNote | null,
    diff: fix.data.diff,
    stats: fix.data.files_changed === null ? undefined : `${fix.data.files_changed} file, +${fix.data.lines_added} -${fix.data.lines_removed} lines`,
  });
}

main().catch((error: unknown) => {
  // Name only: never the message (it can carry request details).
  fail(`The run stopped: ${error instanceof Error ? error.name : "unknown error"}.`);
});
