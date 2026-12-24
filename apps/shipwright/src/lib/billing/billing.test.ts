import assert from "node:assert/strict";
import test from "node:test";
import type { Database } from "@repo/db";
import type { SupabaseClient } from "@supabase/supabase-js";
import { AppBilling, BillingReadError, getAppBilling } from "./billing.ts";

const FREE = {
  plan: "free",
  fixesAllowed: false,
  guardian: null,
  fixPack: null,
  audit: { blockedReason: "free_limit", nextFreeAuditAt: "2026-12-29T10:00:00+00:00" },
};
const FIX_PACK = { plan: "fix_pack", fixesAllowed: true, guardian: null, fixPack: { endsAt: "2027-01-21T10:00:00+00:00" }, audit: { blockedReason: null, nextFreeAuditAt: null } };
const GUARDIAN = {
  plan: "guardian",
  fixesAllowed: true,
  guardian: { status: "past_due", periodEnd: "2027-01-21T10:00:00+00:00", cancelAtPeriodEnd: true },
  fixPack: null,
  audit: { blockedReason: null, nextFreeAuditAt: null },
};

// The smallest client that getAppBilling needs: rpc() answering what the database would.
const clientAnswering = (answer: { data: unknown; error: { code: string } | null }) =>
  ({ rpc: async () => answer }) as unknown as SupabaseClient<Database>;

test("AppBilling parses a free app, a Fix Pack app and a Guardian app", () => {
  assert.equal(AppBilling.parse(FREE).audit.blockedReason, "free_limit");
  assert.equal(AppBilling.parse(FIX_PACK).fixPack?.endsAt, "2027-01-21T10:00:00+00:00");
  assert.equal(AppBilling.parse(GUARDIAN).guardian?.cancelAtPeriodEnd, true);
});

test("AppBilling refuses a plan or a reason it does not know", () => {
  assert.equal(AppBilling.safeParse({ ...FREE, plan: "enterprise" }).success, false);
  assert.equal(AppBilling.safeParse({ ...FREE, audit: { blockedReason: "mystery", nextFreeAuditAt: null } }).success, false);
  assert.equal(AppBilling.safeParse({ ...FREE, guardian: { status: "canceled", periodEnd: null, cancelAtPeriodEnd: false } }).success, false);
});

test("getAppBilling: null from the database means 'not yours'", async () => {
  assert.equal(await getAppBilling(clientAnswering({ data: null, error: null }), "a0000000-0000-4000-8000-000000000001"), null);
});

test("getAppBilling returns the parsed plan", async () => {
  const billing = await getAppBilling(clientAnswering({ data: GUARDIAN, error: null }), "a0000000-0000-4000-8000-000000000001");
  assert.equal(billing?.plan, "guardian");
});

test("getAppBilling throws on a database error and on a shape it does not know (never a guessed 'free')", async () => {
  await assert.rejects(() => getAppBilling(clientAnswering({ data: null, error: { code: "42501" } }), "a0000000-0000-4000-8000-000000000001"), (error: unknown) => error instanceof BillingReadError && error.code === "42501");
  await assert.rejects(() => getAppBilling(clientAnswering({ data: { plan: "free" }, error: null }), "a0000000-0000-4000-8000-000000000001"), (error: unknown) => error instanceof BillingReadError && error.code === "bad_shape");
});
