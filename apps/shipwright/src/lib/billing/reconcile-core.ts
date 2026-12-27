// The daily check: does our database still agree with Stripe about Guardian? A webhook can be lost (a wrong address or secret for
// longer than Stripe's 3 days of retries), and then a canceled customer would keep access for ever. A row whose period ended more
// than a day ago should have been renewed or ended by now, so we ask Stripe. Pure: the database and Stripe come in as `deps`.
// It only ever writes what Stripe answered: an error changes nothing, and the row is tried again tomorrow. Logs carry ids and words.
import type { ApplyStatus, SubscriptionLike } from "./apply-core.ts";
import type { DunningData } from "./dunning-core.ts";

export const STALE_AFTER_MS = 24 * 60 * 60 * 1000;
// No new row is started after this, so the step ends well inside the route's time limit, even when Stripe is slow.
export const TIME_BUDGET_MS = 100_000;

export type StaleRow = { orgId: string; subscriptionRef: string };

export type ReconcileDeps = {
  // Guardian rows that still give access (active or past_due) and whose period ended before `before`.
  staleRows(before: string): Promise<StaleRow[]>;
  retrieveSubscription(id: string): Promise<SubscriptionLike>;
  applySubscription(subscription: SubscriptionLike, eventAt: Date): Promise<ApplyStatus>;
  // Starts our "payment failed" emails: the webhook that should have done it never came.
  notifyPastDue(data: DunningData): Promise<void>;
  clock(): number;
  log(message: string): void;
};

export type ReconcileResult = { checked: number; applied: number; failed: number };

export async function reconcileWith(deps: ReconcileDeps, now: Date = new Date()): Promise<ReconcileResult> {
  const rows = await deps.staleRows(new Date(now.getTime() - STALE_AFTER_MS).toISOString());
  const result: ReconcileResult = { checked: 0, applied: 0, failed: 0 };
  const stopAt = deps.clock() + TIME_BUDGET_MS;

  for (const { orgId, subscriptionRef } of rows) {
    if (deps.clock() >= stopAt) {
      deps.log(`[billing] reconcile: out of time, ${rows.length - result.checked} row(s) left for tomorrow`);
      break;
    }
    result.checked += 1;
    const who = `subscription=${subscriptionRef} org=${orgId}`;
    try {
      const subscription = await deps.retrieveSubscription(subscriptionRef);
      // `now` was taken BEFORE that read, so a later webhook normally wins (a cancel always does).
      const status = await deps.applySubscription(subscription, now);
      if (status === "updated") {
        result.applied += 1;
        deps.log(`[billing] ATTENTION: a webhook was missed; corrected from Stripe (${who}). Check the webhook endpoint.`);
        const appId = subscription.metadata?.app_id;
        const periodEnd = subscription.items.data[0]?.current_period_end;
        if (subscription.status === "past_due" && appId && periodEnd !== undefined) {
          await deps.notifyPastDue({ orgId, appId, subscriptionId: subscriptionRef, periodEnd: new Date(periodEnd * 1000).toISOString() });
        }
      } else {
        result.failed += 1;
        deps.log(`[billing] ATTENTION: Guardian is past its end date and could not be corrected (${who} result=${status}). Check it in Stripe.`);
      }
    } catch (error) {
      result.failed += 1;
      deps.log(`[billing] reconcile: could not finish (${who} error=${error instanceof Error ? error.name : "unknown"})`);
    }
  }
  return result;
}
