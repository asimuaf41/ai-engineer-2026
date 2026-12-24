// Point 6 of the reality check: the list of fields we read matches the code, and every subscription field has a test that changes it in a
// REAL event and looks at what we would write.
import assert from "node:assert/strict";
import test from "node:test";
import { type ApplyDeps, applySubscriptionWith } from "./apply-core.ts";
import { STRIPE_FIELDS } from "./stripe-fields.ts";
import { fixture, type FixtureSubscription } from "./stripe-fixtures.ts";
import { ChargeSchema, DisputeSchema, SessionSchema, SubscriptionSchema } from "./webhook-core.ts";

type Written = Parameters<ApplyDeps["syncGuardian"]>[0];

// The real path of a subscription event: the webhook's schema, then apply-core. null = the schema refused it (500, Stripe retries).
async function written(change: (s: Record<string, unknown> & FixtureSubscription) => void): Promise<Written | null | "nothing"> {
  const subscription = fixture("subscription-created").data.object;
  change(subscription);
  const parsed = SubscriptionSchema.safeParse(subscription);
  if (!parsed.success) return null;
  let seen: Written | "nothing" = "nothing";
  const deps = {
    syncGuardian: async (args: Written) => {
      seen = args;
      return { data: "updated", errorCode: null };
    },
    log: () => {},
  } as unknown as ApplyDeps;
  await applySubscriptionWith(deps, parsed.data, new Date(0));
  return seen as Written | "nothing";
}
const row = async (change: Parameters<typeof written>[0]): Promise<Written> => {
  const result = await written(change);
  assert.ok(result && result !== "nothing", "expected a database write");
  return result;
};

const topLevel = (object: string) => [...new Set(STRIPE_FIELDS.filter((f) => f.object === object && f.readIn.includes("webhook-core")).map((f) => f.field.split(/[.[]/)[0]!))].sort();

test("the list and the webhook's schemas name the same fields", () => {
  assert.deepEqual(topLevel("subscription"), Object.keys(SubscriptionSchema.shape).sort());
  assert.deepEqual(topLevel("checkout.session"), Object.keys(SessionSchema.shape).sort());
  assert.deepEqual(topLevel("charge"), Object.keys(ChargeSchema.shape).sort());
  assert.deepEqual(topLevel("dispute"), Object.keys(DisputeSchema.shape).sort());
});

test("changed fields are marked, each with a source", () => {
  const changed = STRIPE_FIELDS.filter((f) => f.changed);
  assert.deepEqual(changed.map((f) => f.field).sort(), ["cancel_at", "cancel_at_period_end", "items.data[].current_period_end"]);
  for (const f of changed) assert.match(f.changed!.source, /^https:\/\/docs\.stripe\.com\//);
});

test("every listed subscription field is really in a Stripe event", () => {
  const real = fixture("subscription-created").data.object;
  for (const { field } of STRIPE_FIELDS.filter((f) => f.object === "subscription")) {
    if (field === "items.data[].current_period_end") assert.equal(typeof real.items.data[0]?.current_period_end, "number");
    else assert.ok(field in real, `${field} is not in the real event`);
  }
});

test("id: becomes the subscription reference", async () => {
  assert.equal((await row((s) => (s.id = "sub_other"))).subscriptionRef, "sub_other");
});

test("status: passed to the database as Stripe says it", async () => {
  for (const status of ["active", "past_due", "canceled"]) assert.equal((await row((s) => (s.status = status))).providerStatus, status);
});

test("metadata: the org and app come from it, and without them nothing is written", async () => {
  const sent = await row(() => {});
  assert.deepEqual([sent.orgId, sent.appId], ["aaaaaaaa-0000-4000-8000-0000000000f1", "a0000000-0000-4000-8000-0000000000f1"]);
  assert.equal(await written((s) => (s.metadata = {})), "nothing");
});

test("latest_invoice: present as an id on a real subscription (the duplicate refund starts from it)", () => {
  assert.match(String(fixture("subscription-created").data.object.latest_invoice), /^in_/);
});

test("cancel_at alone (the flag false) means the plan is ending", async () => {
  assert.equal((await row((s) => Object.assign(s, { cancel_at: 1_900_000_000, cancel_at_period_end: false }))).cancelAtPeriodEnd, true);
});

test("cancel_at_period_end alone (no cancel_at) means the plan is ending", async () => {
  assert.equal((await row((s) => Object.assign(s, { cancel_at: null, cancel_at_period_end: true }))).cancelAtPeriodEnd, true);
});

test("neither cancel field means the plan is not ending; a missing flag is refused, not guessed", async () => {
  assert.equal((await row((s) => Object.assign(s, { cancel_at: null, cancel_at_period_end: false }))).cancelAtPeriodEnd, false);
  assert.equal(await written((s) => delete (s as Partial<FixtureSubscription>).cancel_at_period_end), null);
});

test("current_period_end: the end date comes from the item", async () => {
  assert.equal((await row((s) => (s.items.data[0]!.current_period_end = 1_900_000_000))).periodEnd, new Date(1_900_000_000_000).toISOString());
});

test("the old shape (period on the subscription, not the item) is refused, never silently ignored", async () => {
  const result = await written((s) => {
    s.current_period_end = s.items.data[0]!.current_period_end;
    delete (s.items.data[0] as Record<string, unknown>).current_period_end;
  });
  assert.equal(result, null);
});
