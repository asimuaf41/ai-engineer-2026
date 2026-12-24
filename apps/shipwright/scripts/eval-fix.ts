// Fix eval: makes a fix for every planted bug of the Vibe Notes audit, scores it against the answer key
// (evals/fix/vibe-notes.fixes.json), discards each fix right away, and prints one table plus the numbers.
//
//   pnpm --filter shipwright eval:fix -- --app <appId>
//   pnpm --filter shipwright eval:fix -- --app <appId> --max-cost 1.5 --allow-remote
//
// It NEVER opens a pull request and never calls a GitHub write API: it only uses makeFix (which reads GitHub), then discardFix.
// It uses the ADMIN client and acts as an owner or admin of the app's workspace, so it refuses to run in production, and refuses a REMOTE
// Supabase project unless you add --allow-remote. Agent items call the real model (FIX_MODEL, the default is Haiku) and cost money:
// the run stops before the next AI fix once the total passes --max-cost (default $2.50). A finding that already has a live fix is skipped,
// never discarded. The product's AI limit (5 fixes an hour per app) is NOT bypassed: an item it blocks is "not run".
// Saved: evals/fix/results/<date>-<model>.json (ids, rule ids, plans, results, numbers). No code, no diffs, no quotes.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { parseArgs } from "node:util";
import { z } from "zod";
import { applyEdits, isApplyError } from "../src/lib/fix/apply";
import {
  buildResultJson,
  computeNumbers,
  describeChecks,
  formatNumbers,
  formatProblems,
  formatTable,
  isForbidden,
  judgeFix,
  parseFixKey,
  type EvalRow,
  type FixKey,
  type KeyItem,
} from "../src/lib/fix/eval-core";
import { methodFor, planFor, TOO_MANY_AI_FIXES } from "../src/lib/fix/plan";
import type { FixEdit } from "../src/lib/fix/types";
import { createAdminClient } from "../src/lib/supabase/admin";
import { printSupabaseHost } from "../src/lib/env-host";

printSupabaseHost();

const APP_ROOT = path.resolve(import.meta.dirname, "..");
const DEFAULT_KEY = "evals/fix/vibe-notes.fixes.json";
const DEFAULT_MAX_COST = 2.5;
const WORST_AI_FIX_USD = 0.4;

function fail(message: string): never {
  console.error(`\n${message}\n`);
  process.exit(1);
}

function dbFail(what: string, error: { code?: string } | null): never {
  return fail(`Could not read ${what} (database code ${error?.code ?? "unknown"}).`);
}

// Same check as try-fix.ts: is the app talking to a database on this machine?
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

const EditsSchema = z.array(z.object({ path: z.string(), kind: z.enum(["replace", "create"]), find: z.string().optional(), replace: z.string() })).min(1).max(4);

type FindingRow = { id: string; rule_id: string; symbol: string | null; status: string; fingerprint: string };
type Made = { edits: FixEdit[]; originals: Map<string, string> };

async function main(): Promise<void> {
  if (process.env.NODE_ENV === "production") fail("Refusing to run: this is a local dev script that uses the admin client, and NODE_ENV is production.");

  const args = process.argv.slice(2).filter((arg) => arg !== "--");
  const { values } = parseArgs({ args, options: { app: { type: "string" }, key: { type: "string", default: DEFAULT_KEY }, "max-cost": { type: "string" }, "allow-remote": { type: "boolean", default: false }, debug: { type: "boolean", default: false } } });
  if (!values.app) fail("Missing --app <appId>. Example: pnpm --filter shipwright eval:fix -- --app 00000000-0000-0000-0000-000000000000");
  const appId = values.app;
  const maxCost = values["max-cost"] === undefined ? DEFAULT_MAX_COST : Number(values["max-cost"]);
  if (!Number.isFinite(maxCost) || maxCost < 0) fail("--max-cost must be a number of dollars, for example 2.5.");

  const keyFile = path.resolve(APP_ROOT, values.key ?? DEFAULT_KEY);
  let key: FixKey;
  try {
    key = parseFixKey(JSON.parse(readFileSync(keyFile, "utf8")));
  } catch (error) {
    fail(error instanceof SyntaxError ? "The answer key file is not valid JSON." : error instanceof Error ? error.message : "Could not read the answer key file.");
  }
  // Golden files are read now, so a missing one stops the run before any money is spent.
  const golden = new Map<number, string>();
  for (const item of key.items) {
    if (!item.golden) continue;
    try {
      golden.set(item.id, readFileSync(path.resolve(path.dirname(keyFile), item.golden), "utf8"));
    } catch {
      fail(`Item ${item.id}: the golden file "${item.golden}" is missing next to the answer key.`);
    }
  }

  if (!(await isLocalDatabase()) && !values["allow-remote"]) fail("This would use the ADMIN key of a REMOTE Supabase project, and it makes and discards fixes there. If that is what you want, add --allow-remote.");

  const admin = createAdminClient();
  const app = await admin.from("apps").select("id, org_id, repo_full_name").eq("id", appId).maybeSingle();
  if (app.error) dbFail("the app", app.error);
  if (!app.data) fail("No app with that id.");
  const orgId = app.data.org_id;

  const member = await admin.from("org_members").select("user_id").eq("org_id", orgId).in("role", ["owner", "admin"]).limit(1).maybeSingle();
  if (member.error || !member.data) fail("This workspace has no owner or admin to act as.");
  const userId = member.data.user_id;

  // Loaded here, after the checks: these modules read the server keys as soon as they load.
  const { discardFix, findActiveFix, loadFixBase } = await import("../src/lib/fix/db");
  const { FixNotAvailableError, makeFix, readOriginals } = await import("../src/lib/fix/make-fix");
  const { runFixChecks } = await import("../src/lib/fix/checks");
  const { FIX_MODEL } = await import("../src/lib/ai/models");

  const base = await loadFixBase({ orgId, appId });
  if (!base || !base.commitSha) fail("This app has no finished audit yet. Run one first (the Audit page, or try:audit).");
  const baseSha = base.commitSha;

  const found = await admin.from("findings").select("id, rule_id, symbol, status, fingerprint").eq("org_id", orgId).eq("app_id", appId).limit(1000);
  if (found.error) dbFail("the findings", found.error);
  if (found.data.length >= 1000) fail("This app has 1000 findings or more: stopping, because a partial list would give wrong numbers.");
  const findings: FindingRow[] = found.data;
  // Open ones first, so an old "fixed" row of the same rule never hides the live finding.
  const live = (row: FindingRow) => row.status === "open" || row.status === "proven";
  const findingFor = (item: KeyItem): FindingRow | undefined => {
    const same = findings.filter((row) => row.rule_id === item.ruleId && (item.symbol === undefined || row.symbol === item.symbol));
    return same.find(live) ?? same[0];
  };

  console.log(`Fix eval · model ${FIX_MODEL.id} · app ${app.data.repo_full_name} · scanned commit ${baseSha.slice(0, 7)} · cost cap $${maxCost.toFixed(2)}`);
  console.log("Agent items call the real model. Every fix is discarded right after it is judged.\n");

  const rows: EvalRow[] = [];
  const made = new Map<number, Made>();
  const leftBehind: string[] = [];
  const failedFixes: string[] = [];
  let spent = 0;
  let stoppedByCostCap = false;
  let ruleInputs: Awaited<ReturnType<typeof loadInputs>> | undefined;

  async function loadInputs() {
    const { loadAuditInputs } = await import("../src/lib/audit/db");
    const inputs = await loadAuditInputs({ orgId, appId, indexId: base?.indexId ?? "" });
    return { files: inputs.files, chunksByPath: inputs.chunksByPath };
  }

  for (const item of key.items) {
    const started = Date.now();
    const row: EvalRow = { id: item.id, ruleId: item.ruleId, symbol: item.symbol ?? null, expected: item.plan, got: "missing", result: "fail", reasons: [], checks: "-", costUsd: 0, ms: 0, madeFix: false, touched: [] };
    rows.push(row);
    const finish = () => {
      row.ms = Date.now() - started;
      const state = row.result === "pass" ? "PASS" : row.result === "fail" ? "FAIL" : row.result === "skipped" ? "skipped" : "not run";
      console.log(`  #${String(item.id).padStart(2)} ${item.ruleId.padEnd(30)} ${state}${row.madeFix ? `  $${row.costUsd.toFixed(4)}  ${(row.ms / 1000).toFixed(1)}s` : ""}`);
    };

    const finding = findingFor(item);
    if (!finding) {
      row.reasons.push("the audit has no finding for this rule, so no plan could be made");
      finish();
      continue;
    }

    // What the product would do with this finding (a template that gave up is a later question, not part of the first plan).
    const plan = methodFor(item.ruleId, null);

    if (item.plan === "covered") {
      // Prove it: the rules run again on the patched files of the fix that should cover this one.
      const source = item.coveredBy === undefined ? undefined : made.get(item.coveredBy);
      if (!source) {
        row.got = plan;
        row.result = "skipped";
        row.reasons.push(`could not prove it: no fix was made for item ${item.coveredBy}`);
      } else {
        ruleInputs ??= await loadInputs();
        const check = runFixChecks({ edits: source.edits, original: source.originals, ruleInputs, resolves: [finding.fingerprint] });
        row.got = check.ruleRerun === "gone" ? "covered" : plan;
        row.result = row.got === "covered" ? "pass" : "fail";
        if (row.got !== "covered") row.reasons.push(`after the fix of item ${item.coveredBy} the rules still report this finding (re-run says "${check.ruleRerun}")`);
        row.checks = `rule re-run on #${item.coveredBy}'s patch: ${check.ruleRerun === "gone" ? "gone" : check.ruleRerun === "still_there" ? "STILL THERE" : "n/a"}`;
      }
      finish();
      continue;
    }

    row.got = plan;
    if (item.plan === "manual" || item.plan === "expert") {
      row.result = plan === item.plan ? "pass" : "fail";
      if (item.alsoExpert) {
        const second = planFor("rls.privilege_escalation");
        if (second !== "expert") {
          row.result = "fail";
          row.reasons.push(`rls.privilege_escalation should go to an expert, the plan is "${second}"`);
        }
      }
      finish();
      continue;
    }

    // From here the item needs a real fix (template or agent). Nothing starts when it could hurt something that is already there.
    if (plan !== item.plan) {
      row.reasons.push(`the plan is "${plan}", so the fix was not made`);
      finish();
      continue;
    }
    if (!live(finding)) {
      row.result = "skipped";
      row.reasons.push(`the finding is "${finding.status}", not open`);
      finish();
      continue;
    }
    const active = await findActiveFix({ orgId, findingId: finding.id });
    if (active) {
      row.result = "skipped";
      row.reasons.push(`a live fix exists (${active.status}): not touched`);
      finish();
      continue;
    }
    // An AI fix costs up to about $0.40, so the next one starts only if it would still fit under the cap.
    if (plan === "agent" && spent + WORST_AI_FIX_USD > maxCost) {
      stoppedByCostCap = true;
      row.result = "not_run";
      row.reasons.push(`cost cap: $${spent.toFixed(2)} spent, the next fix could cost $${WORST_AI_FIX_USD.toFixed(2)} (cap $${maxCost.toFixed(2)})`);
      finish();
      continue;
    }

    let fixId: string | null = null;
    try {
      const result = await makeFix({ orgId, findingId: finding.id, userId });
      fixId = result.fixId;
      row.madeFix = true;
      if (result.existing) {
        // Another run made it in the same moment. It is not ours, so it is not judged and not discarded.
        fixId = null;
        row.madeFix = false;
        row.result = "skipped";
        row.reasons.push("a fix for this finding appeared at the same moment: not touched");
        continue;
      }

      const fix = await admin.from("fix_prs").select("status, error, risk, checks, note, edits, cost_usd").eq("org_id", orgId).eq("id", result.fixId).single();
      // A normal throw, NOT fail(): process.exit would skip the finally below and leave our own fix undiscarded.
      if (fix.error) throw new Error("could not read the fix back");
      row.costUsd = Number(fix.data.cost_usd);
      spent += row.costUsd;

      const parsedEdits = EditsSchema.safeParse(fix.data.edits);
      const edits: FixEdit[] = parsedEdits.success ? parsedEdits.data : [];
      // A fix that failed has no patch: that is expected. A finished fix whose edits cannot be read is not.
      if (fix.data.status === "failed") failedFixes.push(result.fixId);
      else if (!parsedEdits.success) row.reasons.push("the saved edits could not be read, so touched files were not checked");
      row.touched = edits.map((edit) => edit.path).filter((editPath) => isForbidden(editPath, key.neverTouch));

      const checks = z.object({ applies: z.boolean(), parses: z.boolean(), ruleRerun: z.string() }).safeParse(fix.data.checks);
      row.checks = describeChecks(checks.success ? { ...checks.data } : null);

      if (fix.data.status !== "awaiting_approval" || edits.length === 0) {
        // The fix's own error text is not copied: for an AI fix it can quote code.
        row.reasons.push(`the fix ended as "${fix.data.status}"`);
        continue;
      }

      // The files after the edits, in memory. The originals come from GitHub at the scanned commit (read only).
      const readPaths = edits.filter((edit) => edit.kind === "replace").map((edit) => edit.path);
      const originals = readPaths.length === 0 ? new Map<string, string>() : await readOriginals({ orgId, appId, paths: readPaths, sha: baseSha });
      const applied = applyEdits(originals, edits);
      if (isApplyError(applied)) {
        row.reasons.push("the saved edits do not apply to the scanned code");
        continue;
      }
      made.set(item.id, { edits, originals });

      const note = z.object({ setupSteps: z.array(z.string()) }).safeParse(fix.data.note);
      const outcome = judgeFix(item, golden.get(item.id) ?? null, {
        status: fix.data.status,
        editPaths: edits.map((edit) => edit.path),
        patched: applied.files,
        ruleRerun: checks.success ? checks.data.ruleRerun : null,
        checksOk: checks.success && checks.data.applies && checks.data.parses,
        setupSteps: note.success ? note.data.setupSteps.length : 0,
        riskLevel: fix.data.risk,
      });
      row.result = outcome.ok ? "pass" : "fail";
      row.reasons.push(...outcome.reasons);
      if (item.bonus) row.reasons.push(`bonus (not scored): ${item.bonus}`);
    } catch (error) {
      if (error instanceof FixNotAvailableError) {
        const limited = error.message === TOO_MANY_AI_FIXES;
        row.result = limited ? "not_run" : "fail";
        row.reasons.push(limited ? "the product's AI limit (5 fixes an hour per app) stopped this one: run the eval again in an hour" : error.message);
      } else {
        // Name only: the message of a database or GitHub error can carry request details.
        row.reasons.push(`the run stopped: ${error instanceof Error ? error.name : "unknown error"}`);
      }
    } finally {
      // A failed fix has no patch and is not live. The database refuses to discard it (constraint fix_prs_patch_ready), so it stays as history.
      if (fixId && !failedFixes.includes(fixId)) {
        try {
          await discardFix({ orgId, fixId, userId });
        } catch (error) {
          leftBehind.push(fixId);
          console.error(`  !! could not discard fix ${fixId}: ${error instanceof Error ? error.name : "unknown error"}`);
        }
      }
      finish();
    }
  }

  const numbers = computeNumbers(key, rows);
  console.log(`\n${formatTable(rows)}\n\n${formatNumbers(numbers)}`);
  const problems = formatProblems(rows);
  if (problems) console.log(`\nWhat did not pass, and why:\n${problems}`);
  if (stoppedByCostCap) console.log(`\nThe run stopped making AI fixes at the cost cap ($${maxCost.toFixed(2)}). The numbers above cover only what ran.`);
  if (failedFixes.length > 0) console.log(`\n${failedFixes.length} fix(es) ended as "failed" and were NOT discarded: a failed fix has no patch, is not live, and the database refuses to discard it.`);
  if (leftBehind.length > 0) console.log(`\nWARNING: these fixes were NOT discarded. Discard them on the fix page: ${leftBehind.join(", ")}`);

  const date = new Date().toISOString().slice(0, 10);
  const file = path.resolve(APP_ROOT, "evals/fix/results", `${date}-${FIX_MODEL.id.replace(/[^a-zA-Z0-9._-]/g, "-")}.json`);
  mkdirSync(path.dirname(file), { recursive: true });
  writeFileSync(file, `${JSON.stringify(buildResultJson({ model: FIX_MODEL.id, date, appId, baseSha, rows, numbers, maxCostUsd: maxCost, stoppedByCostCap }), null, 2)}\n`);
  console.log(`\nSaved ${path.relative(APP_ROOT, file)}`);
  if (leftBehind.length > 0) process.exit(1);
}

main().catch((error: unknown) => {
  // Name only: never the message (it can carry request details). --debug is an explicit, local opt-in to see the message.
  if (process.argv.includes("--debug") && error instanceof Error) console.error(`\n[debug] ${error.message}\n${error.stack?.split("\n").slice(1, 6).join("\n") ?? ""}`);
  fail(`The run stopped: ${error instanceof Error ? error.name : "unknown error"}.`);
});
