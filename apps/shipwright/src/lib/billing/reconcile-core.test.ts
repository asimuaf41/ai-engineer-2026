import assert from "node:assert/strict";
import { test } from "node:test";
import type { ApplyStatus, SubscriptionLike } from "./apply-core.ts";
import { type ReconcileDeps, reconcileWith, STALE_AFTER_MS, type StaleRow, TIME_BUDGET_MS } from "./reconcile-core.ts";

const NOW = new Date("2027-01-10T06:00:00Z");
const row = (ref: string): StaleRow => ({ orgId: "org-1", subscriptionRef: ref });
const subscription = (id: string, status: string): SubscriptionLike => ({ id, status, cancel_at_period_end: false, metadata: null, items: { data: [{ current_period_end: 1_800_000_000 }] } });

function setup(rows: StaleRow[], answers: Record<string, string | Error>, result: ApplyStatus = "updated") {
  const seen = { before: "", retrieved: [] as string[], applied: [] as { id: string; status: string; at: string }[], logs: [] as string[], notified: [] as string[], time: 0 };
  const deps: ReconcileDeps = {
    async staleRows(before) {
      seen.before = before;
      return rows;
    },
    async retrieveSubscription(id) {
      seen.retrieved.push(id);
      const answer = answers[id];
      if (answer instanceof Error) throw answer;
      return { ...subscription(id, answer ?? "active"), metadata: { app_id: "app-1" } };
    },
    async applySubscription(found, at) {
      seen.applied.push({ id: found.id, status: found.status, at: at.toISOString() });
      return result;
    },
    notifyPastDue: async (data) => void seen.notified.push(`${data.subscriptionId} ${data.appId} ${data.periodEnd}`),
    clock: () => seen.time,
    log: (message) => void seen.logs.push(message),
  };
  return { deps, seen };
}

test("only rows that ended more than a day ago are asked for", async () => {
  const { deps, seen } = setup([], {});
  assert.deepEqual(await reconcileWith(deps, NOW), { checked: 0, applied: 0, failed: 0 });
  assert.equal(seen.before, new Date(NOW.getTime() - STALE_AFTER_MS).toISOString());
  assert.equal(STALE_AFTER_MS, 24 * 60 * 60 * 1000);
  assert.deepEqual(seen.retrieved, []);
  assert.deepEqual(seen.logs, []);
});

test("a lost cancel and a lost renewal are applied with Stripe's answer, and reported", async () => {
  const { deps, seen } = setup([row("sub_gone"), row("sub_paid")], { sub_gone: "canceled", sub_paid: "active" });
  assert.deepEqual(await reconcileWith(deps, NOW), { checked: 2, applied: 2, failed: 0 });
  assert.deepEqual(seen.applied, [
    { id: "sub_gone", status: "canceled", at: NOW.toISOString() },
    { id: "sub_paid", status: "active", at: NOW.toISOString() },
  ]);
  assert.equal(seen.logs.filter((line) => line.includes("ATTENTION")).length, 2);
});

test("Stripe cannot be read: nothing is applied for that row, and the others still are", async () => {
  const { deps, seen } = setup([row("sub_down"), row("sub_ok")], { sub_down: new Error("secret detail") });
  assert.deepEqual(await reconcileWith(deps, NOW), { checked: 2, applied: 1, failed: 1 });
  assert.deepEqual(seen.applied.map((call) => call.id), ["sub_ok"]);
  assert.ok(seen.logs.some((line) => line.includes("sub_down")));
  assert.ok(!seen.logs.some((line) => line.includes("secret detail")));
});

test("an answer that changes nothing counts as failed, so a person looks", async () => {
  for (const result of ["ignored", "stale", "failed"] as const) {
    const { deps, seen } = setup([row("sub_odd")], { sub_odd: "paused" }, result);
    assert.deepEqual(await reconcileWith(deps, NOW), { checked: 1, applied: 0, failed: 1 }, result);
    assert.ok(seen.logs.some((line) => line.includes("ATTENTION") && line.includes("sub_odd")));
  }
});

test("a missed failed payment starts our emails; other answers do not", async () => {
  const { deps, seen } = setup([row("sub_late"), row("sub_paid")], { sub_late: "past_due", sub_paid: "active" });
  await reconcileWith(deps, NOW);
  assert.deepEqual(seen.notified, [`sub_late app-1 ${new Date(1_800_000_000_000).toISOString()}`]);
});

test("out of time: no new row is started, and the count says how far it got", async () => {
  const { deps, seen } = setup([row("sub_one"), row("sub_two")], {});
  const retrieve = deps.retrieveSubscription;
  deps.retrieveSubscription = async (id) => {
    seen.time += TIME_BUDGET_MS;
    return retrieve(id);
  };
  assert.deepEqual(await reconcileWith(deps, NOW), { checked: 1, applied: 1, failed: 0 });
  assert.deepEqual(seen.retrieved, ["sub_one"]);
});
