import assert from "node:assert/strict";
import test from "node:test";
import { buildSessionParams, CheckoutInput, createPriceCache, expertAmount, type ExpertRow, idempotencyKey } from "./checkout-core.ts";

const ORG = "aaaaaaaa-0000-4000-8000-000000000001";
const APP = "a0000000-0000-4000-8000-000000000001";
const OTHER_APP = "a0000000-0000-4000-8000-000000000009";
const REQUEST = "e0000000-0000-4000-8000-000000000001";
const USER = "11111111-1111-4111-8111-111111111111";

test("the input has no amount: a hostile one is dropped, not used", () => {
  const parsed = CheckoutInput.parse({ appId: APP, item: "fix_pack", amount: 1, unit_amount: 1, price: "price_cheap" });
  assert.deepEqual(parsed, { appId: APP, item: "fix_pack" });
});

test("the input refuses an unknown item, a bad id, and an expert payment without a request", () => {
  assert.equal(CheckoutInput.safeParse({ appId: APP, item: "free_money" }).success, false);
  assert.equal(CheckoutInput.safeParse({ appId: "not-a-uuid", item: "fix_pack" }).success, false);
  assert.equal(CheckoutInput.safeParse({ appId: APP, item: "expert" }).success, false);
  assert.equal(CheckoutInput.safeParse({ appId: APP, item: "expert", requestId: REQUEST }).success, true);
});

test("expert: the amount is the quote in the database", () => {
  const row: ExpertRow = { org_id: ORG, app_id: APP, status: "quoted", quote_cents: 75000, paid_at: null };
  assert.deepEqual(expertAmount(row, { orgId: ORG, appId: APP }), { cents: 75000 });
  // A request that was never tied to an app can be paid from any app of the workspace.
  assert.deepEqual(expertAmount({ ...row, app_id: null }, { orgId: ORG, appId: APP }), { cents: 75000 });
});

test("expert: missing, other workspace, other app, already paid and not quoted are all refused", () => {
  const row: ExpertRow = { org_id: ORG, app_id: APP, status: "quoted", quote_cents: 75000, paid_at: null };
  assert.deepEqual(expertAmount(null, { orgId: ORG, appId: APP }), { error: "not_found" });
  assert.deepEqual(expertAmount(row, { orgId: "bbbbbbbb-0000-4000-8000-000000000002", appId: APP }), { error: "not_found" });
  assert.deepEqual(expertAmount(row, { orgId: ORG, appId: OTHER_APP }), { error: "not_found" });
  assert.deepEqual(expertAmount({ ...row, status: "accepted", paid_at: "2026-12-20T10:00:00Z" }, { orgId: ORG, appId: APP }), { error: "already_paid" });
  assert.deepEqual(expertAmount({ ...row, status: "new", quote_cents: null }, { orgId: ORG, appId: APP }), { error: "not_quoted" });
});

const base = { orgId: ORG, appId: APP, slug: "acme", customerRef: "cus_123", origin: "https://shipwright.test/" };

test("a Fix Pack session: one-time payment, the facts on the session AND on the payment", () => {
  const params = buildSessionParams({ ...base, item: "fix_pack", line: { price: "price_fp", quantity: 1 } });
  const facts = { org_id: ORG, app_id: APP, item: "fix_pack" };
  assert.equal(params.mode, "payment");
  assert.deepEqual(params.metadata, facts);
  assert.deepEqual(params.payment_intent_data, { metadata: facts });
  assert.equal(params.subscription_data, undefined);
  assert.equal(params.client_reference_id, ORG);
  assert.equal(params.customer, "cus_123");
  assert.equal(params.allow_promotion_codes, true);
});

test("a Guardian session: subscription, the facts on the session AND on the subscription", () => {
  const params = buildSessionParams({ ...base, item: "guardian_year", line: { price: "price_gy", quantity: 1 } });
  assert.equal(params.mode, "subscription");
  assert.deepEqual(params.subscription_data, { metadata: params.metadata });
  assert.equal(params.payment_intent_data, undefined);
});

test("the return addresses use our own site, keep Stripe's placeholder unescaped, and drop the param on cancel", () => {
  const params = buildSessionParams({ ...base, item: "fix_pack", line: { price: "price_fp", quantity: 1 } });
  assert.equal(params.success_url, `https://shipwright.test/o/acme/apps/${APP}/billing?checkout={CHECKOUT_SESSION_ID}`);
  assert.equal(params.cancel_url, `https://shipwright.test/o/acme/apps/${APP}/billing`);
});

test("an expert session carries the request id and an amount made only from the quote", () => {
  const params = buildSessionParams({
    ...base,
    item: "expert",
    requestId: REQUEST,
    line: { price_data: { currency: "usd", unit_amount: 75000, product_data: { name: "Shipwright Expert" } }, quantity: 1 },
  });
  assert.equal(params.metadata.request_id, REQUEST);
  assert.deepEqual(params.payment_intent_data?.metadata, params.metadata);
  const [line] = params.line_items;
  assert.ok(line && "price_data" in line && line.price_data.unit_amount === 75000);
});

test("idempotency key: a double click gets one key, a later click or another quote gets another", () => {
  const at = Date.UTC(2026, 11, 22, 10, 0, 0);
  const a = idempotencyKey({ userId: USER, appId: APP, item: "fix_pack", nowMs: at });
  assert.equal(a, idempotencyKey({ userId: USER, appId: APP, item: "fix_pack", nowMs: at + 5 * 60 * 1000 - 1 }));
  assert.notEqual(a, idempotencyKey({ userId: USER, appId: APP, item: "fix_pack", nowMs: at + 10 * 60 * 1000 }));
  assert.notEqual(a, idempotencyKey({ userId: USER, appId: APP, item: "guardian_month", nowMs: at }));
  const first = idempotencyKey({ userId: USER, appId: APP, item: "expert", requestId: REQUEST, nowMs: at });
  const second = idempotencyKey({ userId: USER, appId: APP, item: "expert", requestId: "e0000000-0000-4000-8000-000000000002", nowMs: at });
  assert.notEqual(first, second);
  assert.ok(first.length <= 255);
});

test("the price cache keeps a found price for 5 minutes and asks again for a missing one", async () => {
  let now = 0;
  let calls = 0;
  const cache = createPriceCache(5 * 60 * 1000, () => now);
  const load = async () => {
    calls += 1;
    return "price_1";
  };
  assert.equal(await cache.get("fix_pack_v1", load), "price_1");
  now = 4 * 60 * 1000;
  assert.equal(await cache.get("fix_pack_v1", load), "price_1");
  assert.equal(calls, 1);
  now = 5 * 60 * 1000;
  await cache.get("fix_pack_v1", load);
  assert.equal(calls, 2);

  let missingCalls = 0;
  const missing = async () => {
    missingCalls += 1;
    return null;
  };
  assert.equal(await cache.get("guardian_year_v1", missing), null);
  assert.equal(await cache.get("guardian_year_v1", missing), null);
  assert.equal(missingCalls, 2);
});
