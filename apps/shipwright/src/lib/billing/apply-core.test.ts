import assert from "node:assert/strict";
import test from "node:test";
import { type ApplyDeps, applyCheckoutSessionWith, applySubscriptionWith, type DbResult, type SessionLike, type SubscriptionLike } from "./apply-core.ts";

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const APP = "a0000000-0000-4000-8000-000000000001";
const REQUEST = "e0000000-0000-4000-8000-000000000001";
const ok = <T>(data: T): DbResult<T> => ({ data, errorCode: null });
const failed = <T>(code: string): DbResult<T> => ({ data: null, errorCode: code });

// A fake that records every call, so a test can say "this never reached the database".
function fake(overrides: Partial<ApplyDeps> = {}) {
  const calls: string[] = [];
  const logs: string[] = [];
  const sub: SubscriptionLike = { id: "sub_1", status: "active", cancel_at_period_end: false, metadata: { org_id: ORG, app_id: APP }, items: { data: [{ current_period_end: 1_800_000_000 }] } };
  const deps: ApplyDeps = {
    grantFixPack: async (args) => {
      calls.push(`grant:${args.sourceRef}:${args.amountCents}:${args.currency}`);
      return ok("entitlement-id");
    },
    markExpertPaid: async (args) => {
      calls.push(`expert:${args.requestId}:${args.paymentRef}:${args.amountCents}`);
      return ok("paid");
    },
    syncGuardian: async (args) => {
      calls.push(`sync:${args.subscriptionRef}:${args.providerStatus}:${args.periodEnd}`);
      return ok("created");
    },
    retrieveSubscription: async () => sub,
    cancelDuplicate: async (id) => {
      calls.push(`cancel:${id}`);
      return { refunded: true };
    },
    log: (message) => logs.push(message),
    ...overrides,
  };
  return { deps, calls, logs, sub };
}

const session = (overrides: Partial<SessionLike> = {}): SessionLike => ({
  id: "cs_1",
  mode: "payment",
  payment_status: "paid",
  payment_intent: "pi_1",
  subscription: null,
  amount_total: 14900,
  currency: "usd",
  metadata: { org_id: ORG, app_id: APP, item: "fix_pack" },
  ...overrides,
});

test("a test event with no org or app is ignored and touches nothing", async () => {
  const { deps, calls } = fake();
  assert.equal(await applyCheckoutSessionWith(deps, session({ metadata: null })), "ignored");
  assert.equal(await applyCheckoutSessionWith(deps, session({ metadata: { org_id: ORG } })), "ignored");
  assert.equal(await applyCheckoutSessionWith(deps, session({ metadata: { org_id: "x", app_id: "y", item: "fix_pack" } })), "ignored");
  assert.deepEqual(calls, []);
});

test("an unpaid session waits and writes nothing", async () => {
  const { deps, calls } = fake();
  assert.equal(await applyCheckoutSessionWith(deps, session({ payment_status: "unpaid" })), "waiting");
  assert.deepEqual(calls, []);
});

test("a paid Fix Pack is granted with the payment id, the amount and the currency", async () => {
  const { deps, calls } = fake();
  assert.equal(await applyCheckoutSessionWith(deps, session()), "granted");
  assert.deepEqual(calls, ["grant:pi_1:14900:usd"]);
});

test("the payment may arrive expanded (an object) and still gives its id", async () => {
  const { deps, calls } = fake();
  await applyCheckoutSessionWith(deps, session({ payment_intent: { id: "pi_2" } }));
  assert.deepEqual(calls, ["grant:pi_2:14900:usd"]);
});

test("a paid session without a payment id is ignored: there is nothing safe to key the row on", async () => {
  const { deps, calls } = fake();
  assert.equal(await applyCheckoutSessionWith(deps, session({ payment_intent: null })), "ignored");
  assert.deepEqual(calls, []);
});

test("a database error is 'failed' (so the caller can ask for a retry) and is logged without the amount", async () => {
  const { deps, logs } = fake({ grantFixPack: async () => failed("23503") });
  assert.equal(await applyCheckoutSessionWith(deps, session()), "failed");
  assert.equal(logs.length, 1);
  assert.ok(logs[0]?.includes("23503") && !logs[0]?.includes("14900"));
});

test("an Expert payment records the payment against the request", async () => {
  const { deps, calls } = fake();
  const expert = session({ amount_total: 75000, metadata: { org_id: ORG, app_id: APP, item: "expert", request_id: REQUEST } });
  assert.equal(await applyCheckoutSessionWith(deps, expert), "expert_paid");
  assert.deepEqual(calls, [`expert:${REQUEST}:pi_1:75000`]);
});

test("an Expert payment seen twice says 'already_applied'", async () => {
  const { deps } = fake({ markExpertPaid: async () => ok("already_paid") });
  const expert = session({ amount_total: 75000, metadata: { org_id: ORG, app_id: APP, item: "expert", request_id: REQUEST } });
  assert.equal(await applyCheckoutSessionWith(deps, expert), "already_applied");
});

test("an Expert payment that is not the quote (SWB04) changes nothing and is reported as a mismatch", async () => {
  const { deps, logs } = fake({ markExpertPaid: async () => failed("SWB04") });
  const expert = session({ amount_total: 1, metadata: { org_id: ORG, app_id: APP, item: "expert", request_id: REQUEST } });
  assert.equal(await applyCheckoutSessionWith(deps, expert), "amount_mismatch");
  assert.ok(logs[0]?.includes("does not match the quote"));
});

test("an Expert session with no request id is ignored", async () => {
  const { deps, calls } = fake();
  assert.equal(await applyCheckoutSessionWith(deps, session({ metadata: { org_id: ORG, app_id: APP, item: "expert" } })), "ignored");
  assert.deepEqual(calls, []);
});

test("a subscription checkout reads the subscription from Stripe and syncs it with the period of its first ITEM", async () => {
  const { deps, calls } = fake();
  const result = await applyCheckoutSessionWith(deps, session({ mode: "subscription", payment_intent: null, subscription: "sub_1", metadata: { org_id: ORG, app_id: APP, item: "guardian_month" } }));
  assert.equal(result, "created");
  assert.deepEqual(calls, [`sync:sub_1:active:${new Date(1_800_000_000 * 1000).toISOString()}`]);
});

test("a subscription checkout stamps the change with the time it was given (Stripe's event time)", async () => {
  const stamps: string[] = [];
  const { deps } = fake({
    syncGuardian: async (args) => {
      stamps.push(args.eventAt);
      return ok("created");
    },
  });
  const subscriptionSession = session({ mode: "subscription", payment_intent: null, subscription: "sub_1", metadata: { org_id: ORG, app_id: APP, item: "guardian_month" } });
  await applyCheckoutSessionWith(deps, subscriptionSession, new Date("2026-12-22T10:00:00Z"));
  assert.deepEqual(stamps, ["2026-12-22T10:00:00.000Z"]);
});

test("a free one-time checkout (a 100%-off code) is not granted, and it says so loudly", async () => {
  const { deps, calls, logs } = fake();
  assert.equal(await applyCheckoutSessionWith(deps, session({ payment_status: "no_payment_required", payment_intent: null, amount_total: 0 })), "waiting");
  assert.deepEqual(calls, []);
  assert.ok(logs[0]?.includes("ATTENTION"));
});

test("a subscription event reads org and app from the subscription's own metadata", async () => {
  const { deps, calls, sub } = fake();
  assert.equal(await applySubscriptionWith(deps, sub, new Date("2026-12-22T10:00:00Z")), "created");
  assert.equal(calls.length, 1);
  assert.equal(await applySubscriptionWith(deps, { ...sub, metadata: {} }, new Date()), "ignored");
  assert.equal(await applySubscriptionWith(deps, { ...sub, items: { data: [] } }, new Date()), "ignored");
  assert.equal(calls.length, 1);
});

test("a late older event is passed on as 'stale' and nothing else happens", async () => {
  const { deps, calls, sub } = fake({ syncGuardian: async () => ok("stale") });
  assert.equal(await applySubscriptionWith(deps, sub, new Date("2026-12-01T00:00:00Z")), "stale");
  assert.ok(!calls.some((call) => call.startsWith("cancel")));
});

test("a second Guardian for one app (SWB03) cancels and refunds the NEW subscription", async () => {
  const { deps, calls, logs, sub } = fake({ syncGuardian: async () => failed("SWB03") });
  assert.equal(await applySubscriptionWith(deps, { ...sub, id: "sub_new" }, new Date()), "duplicate_canceled");
  assert.deepEqual(calls, ["cancel:sub_new"]);
  assert.ok(logs[0]?.includes("sub_new"));
});

test("a duplicate that was canceled but had no payment to refund is NOT reported as a clean success", async () => {
  const { deps, sub } = fake({ syncGuardian: async () => failed("SWB03"), cancelDuplicate: async () => ({ refunded: false }) });
  assert.equal(await applySubscriptionWith(deps, sub, new Date()), "duplicate_canceled_no_refund");
});

test("a subscription with nothing to pay now (100%-off code, trial) is applied; a one-time payment with it still waits", async () => {
  const { deps, calls } = fake();
  const free = { payment_status: "no_payment_required", payment_intent: null, amount_total: 0 } as const;
  const subscriptionSession = session({ ...free, mode: "subscription", subscription: "sub_1", metadata: { org_id: ORG, app_id: APP, item: "guardian_month" } });
  assert.equal(await applyCheckoutSessionWith(deps, subscriptionSession), "created");
  assert.equal(calls.length, 1);
  assert.equal(await applyCheckoutSessionWith(deps, session({ ...free })), "waiting");
  assert.equal(calls.length, 1);
});

test("if the duplicate cannot be canceled the status is 'failed', so the event is tried again", async () => {
  const { deps, sub } = fake({
    syncGuardian: async () => failed("SWB03"),
    cancelDuplicate: async () => {
      throw new Error("stripe is down");
    },
  });
  assert.equal(await applySubscriptionWith(deps, sub, new Date()), "failed");
});

test("a subscription with cancel_at_period_end = true is sent to the database as cancel_at_period_end = true", async () => {
  const seen: Array<{ cancelAtPeriodEnd: boolean; eventAt: string }> = [];
  const { deps, sub } = fake({
    syncGuardian: async (args) => {
      seen.push({ cancelAtPeriodEnd: args.cancelAtPeriodEnd, eventAt: args.eventAt });
      return ok("updated");
    },
  });
  const eventAt = new Date("2026-12-22T10:00:00Z");
  assert.equal(await applySubscriptionWith(deps, { ...sub, cancel_at_period_end: true }, eventAt), "updated");
  assert.equal(await applySubscriptionWith(deps, { ...sub, cancel_at_period_end: false }, eventAt), "updated");
  assert.deepEqual(seen, [
    { cancelAtPeriodEnd: true, eventAt: eventAt.toISOString() },
    { cancelAtPeriodEnd: false, eventAt: eventAt.toISOString() },
  ]);
});

test("the result of the database call is logged", async () => {
  const { deps, sub, logs } = fake({ syncGuardian: async () => ok("stale") });
  await applySubscriptionWith(deps, sub, new Date());
  assert.ok(logs.some((line) => line.includes("sub_1") && line.includes("result=stale")));
});

test("cancel_at set while cancel_at_period_end is false still counts as a pending cancel", async () => {
  const seen: boolean[] = [];
  const { deps, sub } = fake({
    syncGuardian: async (args) => {
      seen.push(args.cancelAtPeriodEnd);
      return ok("updated");
    },
  });
  const at = new Date("2026-12-22T10:00:00Z");
  await applySubscriptionWith(deps, { ...sub, cancel_at_period_end: false, cancel_at: 1_800_000_000 }, at);
  await applySubscriptionWith(deps, { ...sub, cancel_at_period_end: false, cancel_at: null }, at);
  await applySubscriptionWith(deps, { ...sub, cancel_at_period_end: false }, at);
  assert.deepEqual(seen, [true, false, false]);
});

test("a second Expert payment, or one for a closed request, is never reported as fine", async () => {
  const expert = session({ amount_total: 75000, metadata: { org_id: ORG, app_id: APP, item: "expert", request_id: REQUEST } });
  for (const [answer, status] of [["paid_twice", "expert_paid_twice"], ["not_open", "expert_not_open"], ["something_new", "failed"]] as const) {
    const { deps } = fake({ markExpertPaid: async () => ok(answer) });
    assert.equal(await applyCheckoutSessionWith(deps, expert), status);
  }
});
