// These tests use Stripe's own signature code (generateTestHeaderString and constructEvent), so "bad signature" is proven for real.
// That is why this file imports "stripe" directly: it is the only way to make a genuine signed header.
import assert from "node:assert/strict";
import test, { afterEach, beforeEach } from "node:test";
import Stripe from "stripe";
import type { ApplyStatus, SessionLike, SubscriptionLike } from "./apply-core.ts";
import { classifyVerifyError, type FinalStatus, handleWebhookWith, type InboxResult, UnreadableEventError, type WebhookDeps, type WebhookEvent, WebhookNotConfiguredError } from "./webhook-core.ts";

const SECRET = "whsec_test_secret_for_unit_tests";
const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const APP = "a0000000-0000-4000-8000-000000000001";
const stripe = new Stripe("sk_test_unit_test_key_never_used");

const session = (over: Record<string, unknown> = {}) => ({
  id: "cs_1",
  object: "checkout.session",
  mode: "payment",
  payment_status: "paid",
  payment_intent: "pi_1",
  subscription: null,
  amount_total: 14900,
  currency: "usd",
  metadata: { org_id: ORG, app_id: APP, item: "fix_pack" },
  customer_details: { email: "ana@acme.test", address: { line1: "1 Private Street" } },
  ...over,
});
const subscription = (over: Record<string, unknown> = {}) => ({
  id: "sub_1",
  object: "subscription",
  status: "active",
  cancel_at_period_end: false,
  metadata: { org_id: ORG, app_id: APP, item: "guardian_month" },
  items: { data: [{ current_period_end: 1_900_000_000 }] },
  ...over,
});
const charge = (over: Record<string, unknown> = {}) => ({ id: "ch_1", object: "charge", refunded: true, payment_intent: "pi_1", ...over });

const CREATED = 1_800_000_000;
const eventOf = (type: string, object: unknown, id = "evt_1") => ({ id, object: "event", type, created: CREATED, api_version: "2026-12-16.endive", data: { object } });

// A genuinely signed request, the way Stripe sends it.
function signed(event: unknown, secret = SECRET) {
  const body = JSON.stringify(event);
  return { body, signature: stripe.webhooks.generateTestHeaderString({ payload: body, secret }) };
}

// ───────────── the post-condition of EVERY test in this file ─────────────
// "processed" must mean a row changed. These are fakes: the default apply writes whenever its status says it changed something, so here the
// guard catches a status mapped to "processed" by mistake, or a hand-written step that forgot to write. It does NOT test the real apply
// step; tests/billing/webhook-db.test.ts does. The fakes write to `rows`; finishEvent compares it with how it looked at beginEvent. A test where
// nothing should change says why with unchangedIsFine(). The real database is checked the same way in tests/billing/webhook-db.test.ts.
const rows = new Map<string, string>();
const violations: string[] = [];
// Event ids that may be "processed" without a change. One event, not the whole test.
const unchangedOk = new Set<string>();
let writes = 0;
const writeRow = (key: string, value: string) => rows.set(key, `${value} #${++writes}`);
const snapshot = () => JSON.stringify([...rows]);
const unchangedIsFine = (eventId: string) => unchangedOk.add(eventId);
// Apply results that by themselves mean "our row is as it should be already".
const NO_NEW_ROW: ReadonlySet<ApplyStatus> = new Set(["already_applied", "duplicate_canceled"]);
const CHANGES_A_ROW: ReadonlySet<ApplyStatus> = new Set(["granted", "expert_paid", "created", "updated"]);

beforeEach(() => {
  rows.clear();
  violations.length = 0;
  unchangedOk.clear();
});
afterEach(() => assert.deepEqual(violations, [], "an event was 'processed' but no row changed"));

// A little world: an inbox that behaves like the database function (processed and ignored are "duplicate"; failed and processing are "retry").
function world(over: Partial<WebhookDeps> = {}) {
  const inbox = new Map<string, "processing" | FinalStatus>();
  const calls: string[] = [];
  const logs: string[] = [];
  const finished: { id: string; status: FinalStatus; orgId: string | null; note: string | null }[] = [];
  const seen: { sessions: SessionLike[]; sessionTimes: Date[]; subscriptions: { subscription: SubscriptionLike; at: Date }[] } = { sessions: [], sessionTimes: [], subscriptions: [] };
  let applyStatus: ApplyStatus = "granted";
  let applied = 0;
  const before = new Map<string, string>();
  let current = "";
  const apply = (key: string) => {
    if (NO_NEW_ROW.has(applyStatus)) unchangedIsFine(current);
    if (CHANGES_A_ROW.has(applyStatus)) writeRow(key, applyStatus);
    return applyStatus;
  };

  const deps: WebhookDeps = {
    verify(body, signature) {
      // The same shape as the real one in webhook.ts: Stripe's own check, with its signature error turned into ours.
      try {
        return stripe.webhooks.constructEvent(body, signature, SECRET) as unknown as WebhookEvent;
      } catch (error) {
        throw classifyVerifyError(error);
      }
    },
    async beginEvent(id, type): Promise<InboxResult> {
      calls.push(`begin:${id}:${type}`);
      before.set(id, snapshot());
      current = id;
      const known = inbox.get(id);
      if (!known) {
        inbox.set(id, "processing");
        return "new";
      }
      return known === "processed" || known === "ignored" ? "duplicate" : "retry";
    },
    async finishEvent(id, status, orgId, note) {
      if (status === "processed" && !unchangedOk.has(id) && before.get(id) === snapshot()) violations.push(id);
      inbox.set(id, status);
      finished.push({ id, status, orgId, note });
    },
    async applyCheckoutSession(value, at) {
      applied += 1;
      seen.sessions.push(value);
      seen.sessionTimes.push(at);
      return apply(value.id);
    },
    async applySubscription(value, at) {
      applied += 1;
      seen.subscriptions.push({ subscription: value, at });
      return apply(value.id);
    },
    appExists: async () => true,
    paymentIntentMetadata: async () => ({ org_id: ORG, app_id: APP, item: "fix_pack" }),
    revokeEntitlement: async (_org, ref) => {
      writeRow(ref, "refunded");
      return true;
    },
    entitlementExists: async () => true,
    retrieveDispute: async () => ({ status: "needs_response" }),
    setDisputeState: async (_org, ref, state) => {
      const result = state === "open" ? "disputed" : state === "lost" ? "refunded" : "restored";
      writeRow(ref, result);
      return result;
    },
    notifyPastDue: async () => {},
    log: { info: (m) => logs.push(m), warn: (m) => logs.push(m), error: (m) => logs.push(m) },
    ...over,
  };
  return { deps, calls, logs, finished, seen, applied: () => applied, setApply: (status: ApplyStatus) => (applyStatus = status) };
}

const run = (deps: WebhookDeps, request: { body: string; signature: string | null }) => handleWebhookWith(deps, request);

// ───────────── the signature ─────────────

test("a request with a valid signature is handled once", async () => {
  const w = world();
  const result = await run(w.deps, signed(eventOf("checkout.session.completed", session())));
  assert.deepEqual(result, { status: 200, body: { ok: true } });
  assert.equal(w.applied(), 1);
  assert.deepEqual(w.finished.map((f) => [f.id, f.status, f.orgId]), [["evt_1", "processed", ORG]]);
});

test("a signature made with another secret is refused: 400, and the inbox is never touched", async () => {
  const w = world();
  const result = await run(w.deps, signed(eventOf("checkout.session.completed", session()), "whsec_somebody_elses_secret"));
  assert.deepEqual(result, { status: 400, body: { error: "bad_signature" } });
  assert.deepEqual(w.calls, []);
  assert.equal(w.applied(), 0);
});

test("a body changed by ONE byte is refused", async () => {
  const w = world();
  const good = signed(eventOf("checkout.session.completed", session()));
  const result = await run(w.deps, { body: good.body.replace("evt_1", "evt_2"), signature: good.signature });
  assert.deepEqual(result, { status: 400, body: { error: "bad_signature" } });
  assert.deepEqual(w.calls, []);
});

test("a missing signature header, an empty one and a made-up one are all 400", async () => {
  const w = world();
  const { body } = signed(eventOf("checkout.session.completed", session()));
  for (const signature of [null, "", "t=1,v1=deadbeef"]) {
    assert.deepEqual(await run(w.deps, { body, signature }), { status: 400, body: { error: "bad_signature" } });
  }
  assert.equal(w.applied(), 0);
});

test("the log says only 'bad signature': no body, no header", async () => {
  const w = world();
  const { body } = signed(eventOf("checkout.session.completed", session()));
  await run(w.deps, { body, signature: "t=1,v1=deadbeef" });
  assert.deepEqual(w.logs, ["[billing] webhook: bad signature"]);
});

test("no webhook secret configured is our fault: 500 (not a 400), and it is logged", async () => {
  const w = world({
    verify() {
      throw new WebhookNotConfiguredError();
    },
  });
  const result = await run(w.deps, { body: "{}", signature: "t=1,v1=x" });
  assert.deepEqual(result, { status: 500, body: { error: "not_configured" } });
  assert.ok(w.logs[0]?.includes("STRIPE_WEBHOOK_SECRET"));
});

// ───────────── twice ─────────────

test("the same event id twice: both answers are 200, the work runs ONCE", async () => {
  const w = world();
  const request = signed(eventOf("checkout.session.completed", session()));
  assert.equal((await run(w.deps, request)).status, 200);
  assert.equal((await run(w.deps, request)).status, 200);
  assert.equal(w.applied(), 1);
  assert.equal(w.finished.length, 1);
  assert.ok(w.logs.some((line) => line.includes("duplicate")));
});

test("an event that failed before is tried again, and then marked processed", async () => {
  const w = world();
  w.setApply("failed");
  const request = signed(eventOf("checkout.session.completed", session()));
  assert.equal((await run(w.deps, request)).status, 500);
  w.setApply("granted");
  assert.equal((await run(w.deps, request)).status, 200);
  assert.deepEqual(w.finished.map((f) => f.status), ["failed", "processed"]);
  assert.equal(w.applied(), 2);
});

// ───────────── what each event does ─────────────

test("an event type we don't use is answered 200 and recorded as ignored", async () => {
  const w = world();
  const result = await run(w.deps, signed(eventOf("invoice.paid", { id: "in_1" })));
  assert.equal(result.status, 200);
  assert.deepEqual(w.finished.map((f) => f.status), ["ignored"]);
  assert.equal(w.applied(), 0);
});

test("a checkout without our org and app (a CLI test event) is ignored and never reaches apply", async () => {
  const w = world();
  const result = await run(w.deps, signed(eventOf("checkout.session.completed", session({ metadata: {} }))));
  assert.equal(result.status, 200);
  assert.deepEqual(w.finished.map((f) => [f.status, f.orgId]), [["ignored", null]]);
  assert.equal(w.applied(), 0);
});

test("an unpaid checkout waits: 200, ignored (async_payment_succeeded finishes it)", async () => {
  const w = world();
  w.setApply("waiting");
  const result = await run(w.deps, signed(eventOf("checkout.session.completed", session({ payment_status: "unpaid" }))));
  assert.equal(result.status, 200);
  assert.equal(w.finished[0]?.status, "ignored");
});

test("async_payment_succeeded is applied like a completed checkout", async () => {
  const w = world();
  await run(w.deps, signed(eventOf("checkout.session.async_payment_succeeded", session())));
  assert.equal(w.seen.sessions[0]?.id, "cs_1");
  assert.equal(w.finished[0]?.status, "processed");
});

test("an event for an app that was deleted is ignored with a log line, and apply is not called", async () => {
  const w = world({ appExists: async () => false });
  const result = await run(w.deps, signed(eventOf("checkout.session.completed", session())));
  assert.equal(result.status, 200);
  assert.deepEqual(w.finished.map((f) => [f.status, f.orgId]), [["ignored", ORG]]);
  assert.equal(w.applied(), 0);
  assert.ok(w.logs.some((line) => line.includes("no longer exists")));
});

test("a subscription event is applied with event.created (seconds) as the time", async () => {
  const w = world();
  w.setApply("updated");
  for (const type of ["customer.subscription.created", "customer.subscription.updated", "customer.subscription.deleted"]) {
    await run(w.deps, signed(eventOf(type, subscription(), `evt_${type}`)));
  }
  assert.equal(w.seen.subscriptions.length, 3);
  assert.equal(w.seen.subscriptions[0]?.at.getTime(), CREATED * 1000);
  assert.deepEqual(w.finished.map((f) => f.status), ["processed", "processed", "processed"]);
});

test("cancel_at on the event's subscription reaches applySubscription (the schema must not drop it)", async () => {
  const w = world();
  w.setApply("updated");
  await run(w.deps, signed(eventOf("customer.subscription.updated", subscription({ cancel_at: 1_900_000_000 }))));
  assert.equal(w.seen.subscriptions[0]?.subscription.cancel_at, 1_900_000_000);
});

test("a late older subscription event ('stale') is ignored, not an error", async () => {
  const w = world();
  w.setApply("stale");
  const result = await run(w.deps, signed(eventOf("customer.subscription.updated", subscription())));
  assert.equal(result.status, 200);
  assert.equal(w.finished[0]?.status, "ignored");
});

// ───────────── refunds ─────────────

test("a full refund of a Fix Pack payment revokes it", async () => {
  const revoked: string[] = [];
  const w = world({
    revokeEntitlement: async (org, ref) => {
      revoked.push(`${org}:${ref}`);
      writeRow(ref, "refunded");
      return true;
    },
  });
  const result = await run(w.deps, signed(eventOf("charge.refunded", charge())));
  assert.equal(result.status, 200);
  assert.deepEqual(revoked, [`${ORG}:pi_1`]);
  assert.deepEqual(w.finished.map((f) => [f.status, f.orgId]), [["processed", ORG]]);
});

test("a partial refund keeps the access: ignored, and Stripe is not even asked", async () => {
  let asked = 0;
  const w = world({
    paymentIntentMetadata: async () => {
      asked += 1;
      return {};
    },
  });
  await run(w.deps, signed(eventOf("charge.refunded", charge({ refunded: false }))));
  assert.equal(w.finished[0]?.status, "ignored");
  assert.equal(asked, 0);
});

test("a refund already applied (nothing to revoke, the row exists) is fine", async () => {
  unchangedIsFine("evt_1"); // revoked before
  const w = world({ revokeEntitlement: async () => false, entitlementExists: async () => true });
  const result = await run(w.deps, signed(eventOf("charge.refunded", charge())));
  assert.equal(result.status, 200);
  assert.equal(w.finished[0]?.status, "processed");
});

test("a refund that comes BEFORE the Fix Pack exists is a failure (500), so Stripe sends it again later", async () => {
  const w = world({ revokeEntitlement: async () => false, entitlementExists: async () => false });
  const result = await run(w.deps, signed(eventOf("charge.refunded", charge())));
  assert.deepEqual(result, { status: 500, body: { error: "webhook_failed" } });
  assert.equal(w.finished[0]?.status, "failed");
  assert.ok(w.finished[0]?.note?.includes("before the Fix Pack"));
});

test("a refund of a payment that is not ours (no org on the PaymentIntent) is ignored", async () => {
  const w = world({ paymentIntentMetadata: async () => ({}) });
  const result = await run(w.deps, signed(eventOf("charge.refunded", charge())));
  assert.equal(result.status, 200);
  assert.deepEqual(w.finished.map((f) => [f.status, f.orgId]), [["ignored", null]]);
});

test("a refunded Expert payment is ignored but shouted about: a person decides", async () => {
  const w = world({ paymentIntentMetadata: async () => ({ org_id: ORG, app_id: APP, item: "expert" }) });
  const result = await run(w.deps, signed(eventOf("charge.refunded", charge())));
  assert.equal(result.status, 200);
  assert.equal(w.finished[0]?.status, "ignored");
  assert.ok(w.logs.some((line) => line.includes("ATTENTION")));
});

// ───────────── when things go wrong ─────────────

test("a thrown error is recorded as failed and answered 500, so Stripe retries", async () => {
  const w = world({
    async applyCheckoutSession() {
      throw new Error("database is down");
    },
  });
  const result = await run(w.deps, signed(eventOf("checkout.session.completed", session())));
  assert.deepEqual(result, { status: 500, body: { error: "webhook_failed" } });
  assert.equal(w.finished[0]?.status, "failed");
  assert.equal(w.finished[0]?.note, "Error"); // the name only: a raw message could quote customer data
});

test("a failed step reported by apply.ts is a 500 too", async () => {
  const w = world();
  w.setApply("failed");
  const result = await run(w.deps, signed(eventOf("checkout.session.completed", session())));
  assert.equal(result.status, 500);
  assert.equal(w.finished[0]?.status, "failed");
});

test("if the inbox itself is down there is nothing to record: 500 and no finish", async () => {
  const w = world({
    async beginEvent() {
      throw new Error("connection refused");
    },
  });
  const result = await run(w.deps, signed(eventOf("checkout.session.completed", session())));
  assert.equal(result.status, 500);
  assert.equal(w.finished.length, 0);
  assert.equal(w.applied(), 0);
});

test("if the work is done but the result can't be written, answer 500: the retry is safe", async () => {
  const w = world({
    async finishEvent() {
      throw new Error("write failed");
    },
  });
  const result = await run(w.deps, signed(eventOf("checkout.session.completed", session())));
  assert.equal(result.status, 500);
  assert.equal(w.applied(), 1);
});

test("a known event we cannot read is a failure (500), never a quiet ignore", async () => {
  const w = world();
  const result = await run(w.deps, signed(eventOf("checkout.session.completed", { id: 42, mode: null })));
  assert.equal(result.status, 500);
  assert.equal(w.finished[0]?.status, "failed");
  assert.ok(w.finished[0]?.note?.startsWith(new UnreadableEventError("checkout.session.completed").name));
  assert.equal(w.applied(), 0);
});

test("an Expert payment that is not the quote: 200 so Stripe stops, recorded as failed, and shouted about", async () => {
  const w = world();
  w.setApply("amount_mismatch");
  const result = await run(w.deps, signed(eventOf("checkout.session.completed", session({ metadata: { org_id: ORG, app_id: APP, item: "expert", request_id: "r" } }))));
  assert.equal(result.status, 200);
  assert.equal(w.finished[0]?.status, "failed");
  assert.ok(w.finished[0]?.note?.includes("amount_mismatch"));
  assert.ok(w.logs.some((line) => line.includes("ATTENTION")));
});

test("a duplicate Guardian that was canceled but not refunded is the same: 200, failed, shouted about", async () => {
  const w = world();
  w.setApply("duplicate_canceled_no_refund");
  const result = await run(w.deps, signed(eventOf("customer.subscription.created", subscription())));
  assert.equal(result.status, 200);
  assert.equal(w.finished[0]?.status, "failed");
  assert.ok(w.logs.some((line) => line.includes("Refund the customer")));
});

test("a duplicate Guardian that was canceled and refunded is processed", async () => {
  const w = world();
  w.setApply("duplicate_canceled");
  await run(w.deps, signed(eventOf("customer.subscription.created", subscription())));
  assert.equal(w.finished[0]?.status, "processed");
});

// ───────────── what we write down ─────────────

test("nothing from the payload (email, address) reaches the logs or the recorded note", async () => {
  const w = world();
  await run(w.deps, signed(eventOf("checkout.session.completed", session())));
  w.setApply("failed");
  await run(w.deps, signed(eventOf("checkout.session.completed", session(), "evt_2")));
  const everything = JSON.stringify([w.logs, w.finished]);
  assert.ok(!everything.includes("ana@acme.test"));
  assert.ok(!everything.includes("Private Street"));
  assert.ok(w.logs.some((line) => line.includes("evt_1") && line.includes("checkout.session.completed") && line.includes("status=processed") && line.includes(ORG)));
});

test("an event made with another API version is logged as a warning, and still handled", async () => {
  const w = world();
  const event = { ...eventOf("invoice.paid", { id: "in_1" }), api_version: "2020-01-01" };
  const result = await run(w.deps, signed(event));
  assert.equal(result.status, 200);
  assert.ok(w.logs.some((line) => line.includes("2020-01-01") && line.includes("2026-12-16.endive")));
});

// ───────────── added after review ─────────────

test("a signature that is too old (a replay) is refused", async () => {
  const w = world();
  const body = JSON.stringify(eventOf("checkout.session.completed", session()));
  const tenMinutesAgo = Math.floor(Date.now() / 1000) - 600;
  const signature = stripe.webhooks.generateTestHeaderString({ payload: body, secret: SECRET, timestamp: tenMinutesAgo });
  assert.deepEqual(await run(w.deps, { body, signature }), { status: 400, body: { error: "bad_signature" } });
  assert.deepEqual(w.calls, []);
});

test("a break on our side while checking the signature is a 500, not a misleading 400", async () => {
  const w = world({
    verify() {
      throw classifyVerifyError(new Error("could not build the client"));
    },
  });
  const result = await run(w.deps, { body: "{}", signature: "t=1,v1=x" });
  assert.deepEqual(result, { status: 500, body: { error: "webhook_failed" } });
});

test("the Stripe signature error (and only that) becomes a bad signature", () => {
  assert.equal(classifyVerifyError({ type: "StripeSignatureVerificationError" }).name, "BadSignatureError");
  assert.equal(classifyVerifyError(new Error("other")).name, "Error");
});

test("a checkout is applied with Stripe's event time, not our clock", async () => {
  const w = world();
  await run(w.deps, signed(eventOf("checkout.session.completed", session())));
  assert.equal(w.seen.sessionTimes[0]?.getTime(), CREATED * 1000);
});

test("work that takes longer than the budget is recorded as failed and answered 500 in time", async () => {
  const w = world({ applyCheckoutSession: () => new Promise(() => {}) });
  const request = signed(eventOf("checkout.session.completed", session()));
  const result = await handleWebhookWith(w.deps, request, 20);
  assert.equal(result.status, 500);
  assert.equal(w.finished[0]?.status, "failed");
  assert.ok(w.finished[0]?.note?.includes("time budget"));
});

test("an error that quotes the customer's data never reaches the recorded note or the logs", async () => {
  const w = world({
    async applyCheckoutSession() {
      throw Object.assign(new Error("No such customer: 'ana@acme.test' at 1 Private Street"), { code: "resource_missing" });
    },
  });
  const result = await run(w.deps, signed(eventOf("checkout.session.completed", session())));
  assert.equal(result.status, 500);
  assert.equal(w.finished[0]?.note, "Error (resource_missing)");
  assert.ok(!JSON.stringify([w.logs, w.finished]).includes("ana@acme.test"));
});

test("an event for a deleted app is still ignored (the spec), but with an ATTENTION line and a note, because the customer may have paid", async () => {
  const w = world({ appExists: async () => false });
  await run(w.deps, signed(eventOf("checkout.session.completed", session())));
  assert.equal(w.finished[0]?.status, "ignored");
  assert.ok(w.finished[0]?.note?.includes("refunds"));
  assert.ok(w.logs.some((line) => line.includes("ATTENTION")));
});

test("refund first, payment second, refund again: the Fix Pack ends up revoked, not free", async () => {
  // A tiny database: the Fix Pack row exists only after the "paid" event is applied.
  const w = world({
    async applyCheckoutSession() {
      writeRow("pi_1", "active");
      return "granted";
    },
    async revokeEntitlement(_org, ref) {
      if (!rows.get(ref)?.startsWith("active")) return false;
      writeRow(ref, "refunded");
      return true;
    },
    entitlementExists: async (_org, ref) => rows.has(ref),
  });
  const refund = signed(eventOf("charge.refunded", charge(), "evt_refund"));
  assert.equal((await run(w.deps, refund)).status, 500); // the refund came first: nothing to revoke yet, Stripe will retry
  assert.equal((await run(w.deps, signed(eventOf("checkout.session.completed", session(), "evt_paid")))).status, 200);
  assert.match(rows.get("pi_1") ?? "", /^active/); // the late grant happened...
  assert.equal((await run(w.deps, refund)).status, 200); // ...and the retried refund takes it back
  assert.match(rows.get("pi_1") ?? "", /^refunded/);
  assert.deepEqual(w.finished.map((f) => [f.id, f.status]), [["evt_refund", "failed"], ["evt_paid", "processed"], ["evt_refund", "processed"]]);
});

test("the guard itself: 'processed' with no row change is caught", async () => {
  // A step that claims it updated the row and did not.
  const w = world({ applySubscription: async () => "updated" });
  await run(w.deps, signed(eventOf("customer.subscription.updated", subscription(), "evt_liar")));
  assert.equal(w.finished[0]?.status, "processed");
  assert.deepEqual(violations, ["evt_liar"]);
  violations.length = 0; // expected here, so the afterEach check passes
});

// ───────────── Disputes, a refund for a deleted app, and Expert payments nobody can use ─────────────

const dispute = (over: Record<string, unknown> = {}) => ({ id: "dp_1", object: "dispute", payment_intent: "pi_1", status: "needs_response", ...over });
const deliverTo = (w: ReturnType<typeof world>, type: string, object: unknown) => handleWebhookWith(w.deps, signed(eventOf(type, object)));

// The status comes from Stripe NOW, never from the copy in the event, so the order of events does not matter.
function disputes(status: string, result: "disputed" | "restored" | "expired" | "refunded" | "unchanged" | "missing", over: Partial<WebhookDeps> = {}) {
  const calls: string[] = [];
  const w = world({
    retrieveDispute: async () => ({ status }),
    setDisputeState: async (_org, ref, state) => {
      calls.push(`${state}:${ref}`);
      if (result !== "unchanged" && result !== "missing") writeRow(ref, result);
      return result;
    },
    ...over,
  });
  return { w, calls };
}

test("a new dispute pauses the Fix Pack and says a person must answer it", async () => {
  const { w, calls } = disputes("needs_response", "disputed");
  assert.equal((await deliverTo(w, "charge.dispute.created", dispute())).status, 200);
  assert.deepEqual(calls, ["open:pi_1"]);
  assert.equal(w.finished[0]?.status, "failed");
  assert.match(w.logs.join("\n"), /ATTENTION.*dp_1/);
});

test("a new dispute on a Guardian payment (no org on it) is shouted about too", async () => {
  const w = world({ paymentIntentMetadata: async () => ({}) });
  await deliverTo(w, "charge.dispute.created", dispute());
  assert.equal(w.finished[0]?.status, "failed");
  assert.match(w.logs.join("\n"), /ATTENTION.*dp_1/);
});

test("a lost dispute takes the Fix Pack back", async () => {
  const { w, calls } = disputes("lost", "refunded");
  await deliverTo(w, "charge.dispute.closed", dispute({ status: "lost" }));
  assert.deepEqual(calls, ["lost:pi_1"]);
  assert.equal(w.finished[0]?.status, "processed");
});

test("a won, closed-warning or prevented dispute restores the Fix Pack", async () => {
  for (const status of ["won", "warning_closed", "prevented"]) {
    const { w, calls } = disputes(status, "restored");
    await deliverTo(w, "charge.dispute.closed", dispute({ status }));
    assert.deepEqual(calls, ["won:pi_1"], status);
  }
});

test("a late 'created' for a dispute that is already won never pauses the pack", async () => {
  const { w, calls } = disputes("won", "unchanged");
  await deliverTo(w, "charge.dispute.created", dispute({ status: "needs_response" }));
  assert.deepEqual(calls, ["won:pi_1"]);
  assert.equal(w.finished[0]?.status, "ignored");
});

test("a dispute before the Fix Pack is recorded is retried (500)", async () => {
  const { w } = disputes("needs_response", "missing", { entitlementExists: async () => false });
  assert.equal((await deliverTo(w, "charge.dispute.created", dispute())).status, 500);
});

test("a dispute for a deleted app is 200 with a note", async () => {
  const { w } = disputes("needs_response", "missing", { appExists: async () => false });
  assert.equal((await deliverTo(w, "charge.dispute.created", dispute())).status, 200);
  assert.match(w.finished[0]?.note ?? "", /no longer exists/);
});

test("a lost Guardian or Expert dispute is for a person", async () => {
  for (const metadata of [{}, { org_id: ORG, app_id: APP, item: "expert" }] as Record<string, string>[]) {
    const w = world({ paymentIntentMetadata: async () => metadata });
    await deliverTo(w, "charge.dispute.closed", dispute({ status: "lost" }));
    assert.equal(w.finished[0]?.status, "failed");
    assert.match(w.logs.join("\n"), /ATTENTION/);
  }
});

test("a WON dispute on a Guardian payment changes nothing", async () => {
  const w = world({ paymentIntentMetadata: async () => ({}), setDisputeState: async () => assert.fail("not a Fix Pack") });
  await deliverTo(w, "charge.dispute.closed", dispute({ status: "won" }));
  assert.equal(w.finished[0]?.status, "ignored");
});

test("a refund for a deleted app is 200 with a note, not a 500 forever", async () => {
  const w = world({ appExists: async () => false, revokeEntitlement: async () => false, entitlementExists: async () => false });
  assert.equal((await deliverTo(w, "charge.refunded", charge())).status, 200);
  assert.equal(w.finished[0]?.status, "ignored");
  assert.match(w.finished[0]?.note ?? "", /no longer exists/);
});

test("an Expert payment made twice, or for a closed request: 200, failed, shouted about", async () => {
  for (const status of ["expert_paid_twice", "expert_not_open"] as ApplyStatus[]) {
    const w = world({ applyCheckoutSession: async () => status });
    assert.equal((await deliverTo(w, "checkout.session.completed", session())).status, 200);
    assert.equal(w.finished[0]?.status, "failed");
    assert.match(w.logs.join("\n"), /ATTENTION/);
  }
});

test("a subscription that is still live for a deleted app is a FAILED row that says to cancel it", async () => {
  const w = world({ appExists: async () => false });
  assert.equal((await deliverTo(w, "customer.subscription.created", subscription())).status, 200);
  assert.equal(w.finished[0]?.status, "failed");
  assert.match(w.logs.join("\n"), /ATTENTION.*[Cc]ancel.*sub_1/);
  const done = world({ appExists: async () => false });
  await deliverTo(done, "customer.subscription.deleted", subscription({ status: "canceled" }));
  assert.equal(done.finished[0]?.status, "ignored");
});

// ───────────── past_due: the two emails start ─────────────
const PERIOD_END = new Date(1_900_000_000 * 1000).toISOString();

test("a subscription that just became past_due asks for the emails, with ids only", async () => {
  const sent: unknown[] = [];
  const w = world({ notifyPastDue: async (data) => void sent.push(data) });
  w.setApply("updated");
  await deliverTo(w, "customer.subscription.updated", subscription({ status: "past_due" }));
  assert.deepEqual(sent, [{ orgId: ORG, appId: APP, subscriptionId: "sub_1", periodEnd: PERIOD_END }]);
});

test("no email is asked for an active subscription or an old event", async () => {
  for (const [status, apply] of [["active", "updated"], ["past_due", "stale"], ["past_due", "ignored"]] as const) {
    const w = world({ notifyPastDue: async () => assert.fail(`${status}/${apply}`) });
    w.setApply(apply);
    assert.equal((await deliverTo(w, "customer.subscription.updated", subscription({ status }))).status, 200);
  }
});

test("if the email request can't be sent, answer 500 so Stripe tries again", async () => {
  const w = world({
    notifyPastDue: async () => {
      throw new Error("inngest down");
    },
  });
  w.setApply("updated");
  assert.equal((await deliverTo(w, "customer.subscription.updated", subscription({ status: "past_due" }))).status, 500);
});
