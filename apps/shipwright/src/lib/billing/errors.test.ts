import assert from "node:assert/strict";
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import {
  AuditLimitError,
  BillingFailedError,
  NeedsPlanError,
  auditLimitResult,
  billingErrorFor,
  billingFailedResult,
  isBillingBlock,
  needsPlanResult,
} from "./errors.ts";

test("SWB01 on a fix -> needs_plan, needs a Fix Pack or Guardian", () => {
  const error = billingErrorFor("fix", "SWB01");
  assert.ok(error instanceof NeedsPlanError);
  assert.deepEqual(needsPlanResult(error), { error: "needs_plan", need: "fix_pack_or_guardian" });
});

test("SWB01 on an audit (push / scheduled) -> needs_plan, needs Guardian", () => {
  const error = billingErrorFor("audit", "SWB01");
  assert.ok(error instanceof NeedsPlanError);
  assert.deepEqual(needsPlanResult(error), { error: "needs_plan", need: "guardian" });
});

test("SWB02 -> audit_limit, with the date from getAppBilling (or null)", () => {
  const error = billingErrorFor("audit", "SWB02");
  assert.ok(error instanceof AuditLimitError);
  assert.deepEqual(auditLimitResult("2026-12-29T09:00:00Z"), { error: "audit_limit", nextFreeAuditAt: "2026-12-29T09:00:00Z" });
  assert.deepEqual(auditLimitResult(null), { error: "audit_limit", nextFreeAuditAt: null });
});

test("SWB03 and SWB04 -> logged (code only) and a generic result", () => {
  const logged: string[] = [];
  const original = console.error;
  console.error = (...args: unknown[]) => void logged.push(args.join(" "));
  try {
    for (const code of ["SWB03", "SWB04"]) {
      const error = billingErrorFor("audit", code);
      assert.ok(error instanceof BillingFailedError);
      assert.equal(error.code, code);
      assert.equal(isBillingBlock(error), false);
    }
  } finally {
    console.error = original;
  }
  assert.equal(logged.length, 2);
  assert.ok(logged[0]?.includes("SWB03") && logged[1]?.includes("SWB04"));
  assert.deepEqual(billingFailedResult(), { error: "billing_failed" });
});

test("other codes are not billing codes", () => {
  for (const code of [undefined, "", "42501", "SWF01", "SWA01", "P0001", "swb01"]) assert.equal(billingErrorFor("fix", code), null);
});

test("only the plan and the limit are 'do not retry'", () => {
  assert.equal(isBillingBlock(new NeedsPlanError("guardian")), true);
  assert.equal(isBillingBlock(new AuditLimitError()), true);
  assert.equal(isBillingBlock(new BillingFailedError("SWB03")), false);
  assert.equal(isBillingBlock(new Error("x")), false);
  assert.equal(isBillingBlock(null), false);
});

// "0 old calls": nothing in src/ may call the ungated functions (scripts/ may; they are admin tools).
function sourceFiles(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return sourceFiles(path);
    return /\.(ts|tsx)$/.test(name) && !name.endsWith(".test.ts") ? [path] : [];
  });
}

test("no source file calls rpc start_fix or queue_scan without the gate", () => {
  const old = /\.rpc\(\s*["'`](start_fix|queue_scan)["'`]/;
  const offenders = sourceFiles("src").filter((file) => old.test(readFileSync(file, "utf8")));
  assert.deepEqual(offenders, []);
});

test("the two doors are really called", () => {
  const read = (file: string) => readFileSync(file, "utf8");
  assert.match(read("src/lib/fix/db.ts"), /\.rpc\(\s*"gated_start_fix"/);
  assert.match(read("src/lib/runs/db.ts"), /\.rpc\(\s*"gated_queue_scan"/);
});

test("early check: a free app needs a plan, a paid app and an unknown app pass (the database decides the last one)", async () => {
  const { needsPlanForFix } = await import("./errors.ts");
  const free = needsPlanForFix({ fixesAllowed: false });
  assert.ok(free instanceof NeedsPlanError);
  assert.deepEqual(needsPlanResult(free), { error: "needs_plan", need: "fix_pack_or_guardian" });
  assert.equal(needsPlanForFix({ fixesAllowed: true }), null);
  assert.equal(needsPlanForFix(null), null);
});

test("a disputed pack asks for the paused paywall, not the normal one", async () => {
  const { needsPlanForFix } = await import("./errors.ts");
  assert.equal(needsPlanForFix({ fixesAllowed: false, fixPackDisputed: true })?.need, "fix_pack_paused");
  assert.equal(needsPlanForFix({ fixesAllowed: true, fixPackDisputed: true }), null);
});
