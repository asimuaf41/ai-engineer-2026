// The billing contract against a REAL database: a real Stripe event (tests/fixtures/stripe), signed the way Stripe signs it, goes through the
// real handleWebhook -> apply.ts -> server.sync_guardian, and then we READ the entitlement row. "200" or "processed" alone proves nothing.
//
//   pnpm --filter shipwright test:billing-db      (needs the local stack: supabase start)
//
// Safety: it takes its keys from `supabase status` (never from a file), refuses any host that is not this machine, and creates and
// removes its own workspace, app and user.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { after, before, beforeEach, test } from "node:test";
import { fileURLToPath } from "node:url";
import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import Stripe from "stripe";
import { FIXTURE_APP_ID as APP, FIXTURE_ORG_ID as ORG } from "../../src/lib/billing/scrub-event";
import { fixture, type FixtureEvent, type FixtureName } from "../../src/lib/billing/stripe-fixtures";

const SECRET = "whsec_local_contract_test_only";
const PASSWORD = "local-contract-test-password-1";
const EMAIL = "billing-contract@example.test";

type Row = { status: string; cancel_at_period_end: boolean; ends_at: string; provider_updated_at: string; updated_at: string; source_ref: string };

let admin: SupabaseClient;
let handleWebhook: (input: { body: string; signature: string | null }) => Promise<{ status: number }>;
let userClient: () => Promise<SupabaseClient>;
const stripe = new Stripe("sk_test_contract_test_never_used");

function localStack(): { url: string; secret: string; publishable: string } {
  const root = fileURLToPath(new URL("../../../../", import.meta.url));
  const out = execFileSync("pnpm", ["exec", "supabase", "status", "-o", "env"], { cwd: root, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] });
  const values = Object.fromEntries([...out.matchAll(/^([A-Z_0-9]+)="?([^"\n]*)"?$/gm)].map((m) => [m[1], m[2]]));
  const url = values.API_URL ?? "";
  const host = new URL(url).hostname;
  if (host !== "127.0.0.1" && host !== "localhost") throw new Error(`Refusing to run: the database host is ${host}, not this machine.`);
  return { url, secret: values.SECRET_KEY ?? "", publishable: values.PUBLISHABLE_KEY ?? "" };
}

const ok = <T extends { error: { message: string } | null }>(response: T, what: string): T => {
  assert.equal(response.error, null, `${what}: ${response.error?.message}`);
  return response;
};

async function cleanUp(): Promise<void> {
  ok(await admin.from("billing_events").delete().like("event_id", "evt_fixture_%"), "delete events");
  ok(await admin.from("orgs").delete().eq("id", ORG), "delete org");
  const users = await admin.auth.admin.listUsers({ perPage: 1000 });
  for (const user of users.data.users) if (user.email === EMAIL) await admin.auth.admin.deleteUser(user.id);
}

before(async () => {
  const stack = localStack();
  // Overwrite whatever the shell has, so this test can never reach a hosted project.
  Object.assign(process.env, {
    SKIP_ENV_VALIDATION: "1",
    NEXT_PUBLIC_SUPABASE_URL: stack.url,
    NEXT_PUBLIC_SUPABASE_PUBLISHABLE_KEY: stack.publishable,
    SUPABASE_SECRET_KEY: stack.secret,
    STRIPE_SECRET_KEY: "sk_test_contract_test_never_used",
    STRIPE_WEBHOOK_SECRET: SECRET,
  });
  // Imported only now: these modules read the variables above when they load.
  ({ handleWebhook } = await import("../../src/lib/billing/webhook"));
  admin = createClient(stack.url, stack.secret, { auth: { persistSession: false, autoRefreshToken: false } });
  userClient = async () => {
    const client = createClient(stack.url, stack.publishable, { auth: { persistSession: false, autoRefreshToken: false } });
    ok(await client.auth.signInWithPassword({ email: EMAIL, password: PASSWORD }), "sign in");
    return client;
  };

  await cleanUp();
  const created = await admin.auth.admin.createUser({ email: EMAIL, password: PASSWORD, email_confirm: true });
  ok(created, "create user");
  ok(await admin.from("orgs").insert({ id: ORG, name: "Billing contract", slug: "billing-contract-test", created_by: created.data.user?.id }), "create org");
  ok(await admin.from("apps").insert({ id: APP, org_id: ORG, name: "Contract app", repo_full_name: "contract/app", default_branch: "main" }), "create app");
});

beforeEach(async () => {
  ok(await admin.from("billing_events").delete().like("event_id", "evt_fixture_%"), "reset events");
  ok(await admin.from("entitlements").delete().eq("org_id", ORG), "reset entitlements");
});

after(async () => {
  if (admin) await cleanUp();
});

async function deliver(event: FixtureEvent): Promise<number> {
  const body = JSON.stringify(event);
  const signature = stripe.webhooks.generateTestHeaderString({ payload: body, secret: SECRET });
  return (await handleWebhook({ body, signature })).status;
}

async function readRow(): Promise<Row | null> {
  const found = ok(await admin.from("entitlements").select("status, cancel_at_period_end, ends_at, provider_updated_at, updated_at, source_ref").eq("app_id", APP).eq("kind", "guardian"), "read row");
  const rows = (found.data ?? []) as Row[];
  assert.ok(rows.length <= 1, "more than one Guardian row");
  return rows[0] ?? null;
}

async function inboxStatus(eventId: string): Promise<string | null> {
  const found = ok(await admin.from("billing_events").select("status").eq("event_id", eventId).maybeSingle(), "read inbox");
  return (found.data as { status: string } | null)?.status ?? null;
}

// The post-condition of every delivery: "processed" MUST have changed the row.
async function deliverAndCheck(event: FixtureEvent): Promise<Row> {
  const previous = await readRow();
  assert.equal(await deliver(event), 200);
  assert.equal(await inboxStatus(event.id), "processed");
  const now = await readRow();
  assert.ok(now, "processed, but there is no entitlement row");
  assert.notDeepEqual(now, previous, "processed, but the entitlement row did not change");
  return now;
}

// A row as it looked BEFORE the event, different in every value the event should write, so "nothing changed" can't pass.
async function seed(event: FixtureEvent, cancelAtPeriodEnd: boolean): Promise<void> {
  ok(
    await admin.schema("server").rpc("sync_guardian", {
      p_org_id: ORG,
      p_app_id: APP,
      p_provider: "stripe",
      p_subscription_ref: event.data.object.id,
      p_provider_status: "past_due",
      p_period_end: "2026-01-01T00:00:00Z",
      p_cancel_at_period_end: cancelAtPeriodEnd,
      p_event_at: new Date((event.created - 100) * 1000).toISOString(),
    }),
    "seed",
  );
}

const time = (value: string): number => new Date(value).getTime();
const periodEnd = (event: FixtureEvent): number => event.data.object.items.data[0]!.current_period_end * 1000;

function assertValues(row: Row, event: FixtureEvent, expected: { status: string; cancel: boolean }): void {
  assert.equal(row.status, expected.status, "status");
  assert.equal(row.cancel_at_period_end, expected.cancel, "cancel_at_period_end");
  assert.equal(time(row.ends_at), periodEnd(event), "ends_at");
  assert.equal(time(row.provider_updated_at), event.created * 1000, "provider_updated_at");
  assert.equal(row.source_ref, event.data.object.id, "source_ref");
}

test("created: a Guardian row appears, active, not ending, end date from the item", async () => {
  const event = fixture("subscription-created");
  assertValues(await deliverAndCheck(event), event, { status: "active", cancel: false });
});

const CASES: { name: FixtureName; status: string; cancel: boolean }[] = [
  { name: "subscription-updated-cancel-at", status: "active", cancel: true },
  { name: "subscription-updated-cancel-at-period-end", status: "active", cancel: true },
  { name: "subscription-deleted", status: "canceled", cancel: false },
];
for (const { name, status, cancel } of CASES) {
  test(`${name}: the row becomes status=${status}, cancel_at_period_end=${cancel}, with the item's end date`, async () => {
    const event = fixture(name);
    await seed(event, !cancel);
    assertValues(await deliverAndCheck(event), event, { status, cancel });
  });
}

test("the same event delivered twice leaves the row exactly as it was", async () => {
  const event = fixture("subscription-created");
  const first = await deliverAndCheck(event);
  assert.equal(await deliver(event), 200);
  assert.deepEqual(await readRow(), first);
});

test("an older event that arrives late is ignored and changes nothing", async () => {
  const newer = fixture("subscription-updated-cancel-at-period-end");
  await seed(newer, false);
  const applied = await deliverAndCheck(newer);
  const older = fixture("subscription-created");
  assert.ok(older.created < newer.created);
  assert.equal(await deliver(older), 200);
  assert.equal(await inboxStatus(older.id), "ignored");
  assert.deepEqual(await readRow(), applied);
});

test("resume (cancel_at back to null, made from the real event) clears the flag", async () => {
  const canceling = fixture("subscription-updated-cancel-at");
  await seed(canceling, false);
  await deliverAndCheck(canceling);
  const resumed = fixture("subscription-updated-cancel-at");
  resumed.id = "evt_fixture_resumed";
  resumed.created += 10;
  resumed.data.object.cancel_at = null;
  assertValues(await deliverAndCheck(resumed), resumed, { status: "active", cancel: false });
});

test("through to the page: after the portal-style cancel (cancel_at only), the billing state is 'guardian_canceling'", async () => {
  const event = fixture("subscription-updated-cancel-at");
  await seed(event, false);
  await deliverAndCheck(event);
  const { getAppBilling } = await import("../../src/lib/billing/billing");
  const { billingView } = await import("../../src/lib/billing/view-model");
  const billing = await getAppBilling((await userClient()) as never, APP);
  assert.ok(billing);
  assert.equal(billingView(billing, true).state, "guardian_canceling");
});

test("the sweeper's call: a Fix Pack past its end date is written down as expired, a running one is left alone", async () => {
  const pack = (sourceRef: string, endsInDays: number) => ({
    org_id: ORG,
    app_id: APP,
    kind: "fix_pack",
    status: "active",
    provider: "stripe",
    source_ref: sourceRef,
    ends_at: new Date(Date.now() + endsInDays * 86_400_000).toISOString(),
  });
  ok(await admin.from("entitlements").insert([pack("pi_fixture_over", -1), pack("pi_fixture_running", 1)]), "insert packs");
  const { expireEntitlements } = await import("../../src/lib/billing/expire");

  assert.ok((await expireEntitlements()) >= 1);
  const found = ok(await admin.from("entitlements").select("source_ref, status").eq("org_id", ORG).order("source_ref"), "read packs");
  assert.deepEqual(found.data, [{ source_ref: "pi_fixture_over", status: "expired" }, { source_ref: "pi_fixture_running", status: "active" }]);
  assert.equal(await expireEntitlements(), 0, "the second run finds nothing");
});

// Stripe sends checkout.session.completed and subscription.created together, and the success page asks too. All of them are the SAME
// subscription. None may be told "this app already has Guardian" (SWB03): that answer cancels and refunds it.
test("concurrent deliveries of one new subscription: every call succeeds, one row", async () => {
  const call = () =>
    admin.schema("server").rpc("sync_guardian", {
      p_org_id: ORG,
      p_app_id: APP,
      p_provider: "stripe",
      p_subscription_ref: "sub_fixture_race",
      p_provider_status: "active",
      p_period_end: "2027-01-19T00:00:00Z",
      p_cancel_at_period_end: false,
      p_event_at: "2026-12-24T00:00:00Z",
    });
  // A race does not happen every time, so try many times.
  for (let round = 0; round < 25; round += 1) {
    ok(await admin.from("entitlements").delete().eq("org_id", ORG), "reset");
    const results = await Promise.all(Array.from({ length: 6 }, call));
    assert.deepEqual(results.map((r) => r.error?.code ?? null), Array(6).fill(null), `round ${round}`);
    assert.equal(results.filter((r) => r.data === "created").length, 1);
    assert.equal((await readRow())?.status, "active");
  }
});

// ───────────── Review fixes (20261224…_billing_review_fixes) ─────────────

const APP2 = "a0000000-0000-4000-8000-0000000000f2";
const at = (iso: string) => ({ p_event_at: iso, p_period_end: "2027-01-19T00:00:00Z" });
const sync = (ref: string, status: string, eventAt: string, appId: string = APP) =>
  admin.schema("server").rpc("sync_guardian", { p_org_id: ORG, p_app_id: appId, p_provider: "stripe", p_subscription_ref: ref, p_provider_status: status, p_cancel_at_period_end: false, ...at(eventAt) });
const addApp2 = async () =>
  ok(await admin.from("apps").upsert({ id: APP2, org_id: ORG, name: "Second app", repo_full_name: "contract/second", default_branch: "main" }), "create app 2");
const deleteApp2 = async () => (await admin.from("apps").delete().eq("id", APP2)).error?.code ?? null;

test("an app with a live Guardian can't be deleted (Disconnect must not leave Stripe charging); after the cancel it can", async () => {
  await addApp2();
  for (const status of ["active", "past_due"]) {
    ok(await sync("sub_fixture_delete", status, "2026-12-24T00:00:00Z", APP2), status);
    assert.equal(await deleteApp2(), "SWB05", status);
  }
  ok(await sync("sub_fixture_delete", "canceled", "2026-12-24T00:00:01Z", APP2), "cancel");
  assert.equal(await deleteApp2(), null);
});

test("an app with a running Fix Pack can't be deleted; an ended one can", async () => {
  await addApp2();
  const row = (ends: number) => ({ org_id: ORG, app_id: APP2, kind: "fix_pack", status: "active", source_ref: "pi_fixture_delete", ends_at: new Date(Date.now() + ends).toISOString() });
  ok(await admin.from("entitlements").insert(row(86_400_000)), "insert");
  assert.equal(await deleteApp2(), "SWB05");
  ok(await admin.from("entitlements").update({ ends_at: new Date(Date.now() - 1000).toISOString() }).eq("source_ref", "pi_fixture_delete"), "end it");
  assert.equal(await deleteApp2(), null);
});

test("a cancel applies even when its time looks older than what we have (two clocks)", async () => {
  ok(await sync("sub_fixture_clock", "active", "2026-12-24T00:00:10Z"), "start");
  const canceled = ok(await sync("sub_fixture_clock", "canceled", "2026-12-24T00:00:00Z"), "cancel");
  assert.equal(canceled.data, "updated");
  assert.equal((await readRow())?.status, "canceled");
});

test("unpaid gives no access, and paying later brings Guardian back", async () => {
  ok(await sync("sub_fixture_unpaid", "active", "2026-12-24T00:00:00Z"), "start");
  ok(await sync("sub_fixture_unpaid", "unpaid", "2026-12-24T00:00:01Z"), "unpaid");
  assert.equal((await readRow())?.status, "expired");
  ok(await sync("sub_fixture_unpaid", "active", "2026-12-24T00:00:02Z"), "paid again");
  assert.equal((await readRow())?.status, "active");
});

test("an unpaid Guardian that comes back after a new one was bought is the duplicate (SWB03)", async () => {
  ok(await sync("sub_fixture_old", "active", "2026-12-24T00:00:00Z"), "old");
  ok(await sync("sub_fixture_old", "unpaid", "2026-12-24T00:00:01Z"), "old unpaid");
  ok(await sync("sub_fixture_new", "active", "2026-12-24T00:00:02Z"), "new");
  assert.equal((await sync("sub_fixture_old", "active", "2026-12-24T00:00:03Z")).error?.code, "SWB03");
});

test("an Expert quote paid twice, or after it was closed, is reported as that", async () => {
  const owner = (ok(await admin.from("orgs").select("created_by").eq("id", ORG).single(), "owner").data as { created_by: string }).created_by;
  const request = ok(await admin.from("expert_requests").insert({ org_id: ORG, app_id: APP, message: "Please look at our auth setup", created_by: owner }).select("id").single(), "request").data as { id: string };
  const pay = (ref: string) => admin.schema("server").rpc("mark_expert_paid", { p_org_id: ORG, p_request_id: request.id, p_payment_ref: ref, p_amount_cents: 49900 });
  ok(await admin.schema("server").rpc("quote_expert", { p_org_id: ORG, p_request_id: request.id, p_cents: 49900, p_note: "one day" }), "quote");
  assert.equal(ok(await pay("pi_fixture_one"), "pay").data, "paid");
  assert.equal(ok(await pay("pi_fixture_one"), "same").data, "already_paid");
  assert.equal(ok(await pay("pi_fixture_two"), "second").data, "paid_twice");
  ok(await admin.from("expert_requests").update({ status: "declined", paid_at: null, payment_ref: null }).eq("id", request.id), "close");
  assert.equal(ok(await pay("pi_fixture_three"), "closed").data, "not_open");
});

test("an app with paid Expert work in progress can't be deleted; once done it can", async () => {
  await addApp2();
  const owner = (ok(await admin.from("orgs").select("created_by").eq("id", ORG).single(), "owner").data as { created_by: string }).created_by;
  const request = ok(await admin.from("expert_requests").insert({ org_id: ORG, app_id: APP2, message: "Please look at our auth setup", created_by: owner, status: "accepted", paid_at: new Date().toISOString(), payment_ref: "pi_fixture_expert" }).select("id").single(), "request").data as { id: string };
  assert.equal(await deleteApp2(), "SWB05");
  ok(await admin.from("expert_requests").update({ status: "done" }).eq("id", request.id), "done");
  assert.equal(await deleteApp2(), null);
});

test("an event of a deleted workspace can still be finished (no 500 on every retry)", async () => {
  ok(await admin.schema("server").rpc("begin_billing_event", { p_provider: "stripe", p_event_id: "evt_fixture_gone", p_type: "charge.refunded" }), "begin");
  ok(await admin.schema("server").rpc("finish_billing_event", { p_provider: "stripe", p_event_id: "evt_fixture_gone", p_status: "ignored", p_org_id: "aaaaaaaa-0000-4000-8000-00000000dead" }), "finish");
  assert.equal(await inboxStatus("evt_fixture_gone"), "ignored");
});

test("unpaid Guardian: the plan read says so, so Manage billing can still be shown", async () => {
  ok(await sync("sub_fixture_portal", "active", "2026-12-24T00:00:00Z"), "start");
  const read = async () => (ok(await (await userClient()).rpc("app_billing", { p_app_id: APP }), "read").data as { unpaid: boolean }).unpaid;
  assert.equal(await read(), false);
  ok(await sync("sub_fixture_portal", "unpaid", "2026-12-24T00:00:01Z"), "unpaid");
  assert.equal(await read(), true);
});

// ───────────── Disputes: the row in the database changes ─────────────
test("a disputed Fix Pack is paused, restored when won, and refunded when lost", async () => {
  const dispute = (state: string) => admin.schema("server").rpc("set_dispute_state", { p_org_id: ORG, p_provider: "stripe", p_source_ref: "pi_fixture_dispute", p_state: state });
  const status = async () => (ok(await admin.from("entitlements").select("status").eq("source_ref", "pi_fixture_dispute").single(), "read").data as { status: string }).status;
  ok(await admin.schema("server").rpc("grant_fix_pack", { p_org_id: ORG, p_app_id: APP, p_provider: "stripe", p_source_ref: "pi_fixture_dispute", p_amount_cents: 14900, p_currency: "usd" }), "grant");
  for (const [state, result, after] of [["open", "disputed", "disputed"], ["won", "restored", "active"], ["open", "disputed", "disputed"], ["lost", "refunded", "refunded"], ["won", "unchanged", "refunded"]] as const) {
    assert.equal(ok(await dispute(state), state).data, result);
    assert.equal(await status(), after);
  }
});

test("daily check: a cancel whose webhook was lost takes the access away, once", async () => {
  const event = fixture("subscription-created");
  const object = event.data.object;
  ok(
    await admin.schema("server").rpc("sync_guardian", {
      p_org_id: ORG,
      p_app_id: APP,
      p_provider: "stripe",
      p_subscription_ref: object.id,
      p_provider_status: "active",
      p_period_end: "2026-01-01T00:00:00Z",
      p_cancel_at_period_end: false,
      p_event_at: "2025-12-01T00:00:00Z",
    }),
    "seed",
  );
  const { reconcileGuardians } = await import("../../src/lib/billing/reconcile");
  const canceled = async () => ({ ...object, status: "canceled" });

  assert.deepEqual(await reconcileGuardians(canceled), { checked: 1, applied: 1, failed: 0 });
  assert.equal((await readRow())?.status, "canceled");
  assert.deepEqual(await reconcileGuardians(canceled), { checked: 0, applied: 0, failed: 0 });
});
