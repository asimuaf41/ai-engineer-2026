// What a paid checkout or a subscription change does to our database. The webhook (Part D) and the checkout success page both call this.
// Every step is safe to run twice: the database functions are idempotent (same payment = same row), so a repeated event changes nothing.
// The database and Stripe come in as `deps`, so tests run without either. The real ones are bound in apply.ts.
// Logs carry ids and status words only: never emails, keys or card data.
import { z } from "zod";

// Only the fields we read. Stripe's own objects fit these shapes, and tests can write them by hand.
export type SessionLike = {
  id: string;
  mode: string;
  payment_status: string;
  payment_intent: string | { id: string } | null;
  subscription: string | { id: string } | null;
  amount_total: number | null;
  currency: string | null;
  metadata: Record<string, string> | null;
};

export type SubscriptionLike = {
  id: string;
  status: string;
  cancel_at_period_end: boolean;
  // With Stripe's "flexible" billing mode a pending cancel sets cancel_at (a timestamp) and leaves cancel_at_period_end false. This is not new in
  // 2026-12-16.endive: see stripe-fields.ts.
  cancel_at?: number | null;
  metadata: Record<string, string> | null;
  // The period moved from the subscription to its items in Stripe API 2025-03-31.basil.
  items: { data: { current_period_end: number }[] };
};

export type DbResult<T> = { data: T | null; errorCode: string | null };

export type ApplyDeps = {
  grantFixPack(args: { orgId: string; appId: string; sourceRef: string; amountCents: number; currency: string }): Promise<DbResult<string>>;
  markExpertPaid(args: { orgId: string; requestId: string; paymentRef: string; amountCents: number }): Promise<DbResult<string>>;
  syncGuardian(args: {
    orgId: string;
    appId: string;
    subscriptionRef: string;
    providerStatus: string;
    periodEnd: string;
    cancelAtPeriodEnd: boolean;
    eventAt: string;
  }): Promise<DbResult<string>>;
  retrieveSubscription(id: string): Promise<SubscriptionLike>;
  // Refunds the payment of its latest invoice and cancels the subscription. Safe to run again after a half-done try.
  cancelDuplicate(subscriptionId: string): Promise<{ refunded: boolean }>;
  log(message: string): void;
};

export type ApplyStatus =
  | "ignored" // not ours (a CLI test event) or something we can't use
  | "waiting" // not paid yet (a slow payment method): a later event finishes it
  | "granted" // a Fix Pack is on
  | "expert_paid"
  | "already_applied"
  | "created" // Guardian started
  | "updated"
  | "stale" // an older event arrived late
  | "duplicate_canceled" // the app already had Guardian, so the new subscription was canceled and refunded
  | "duplicate_canceled_no_refund" // ... canceled, but no payment to refund was found: a person must check the customer
  | "amount_mismatch" // the Expert payment is not the quote: nothing changed, a person must look
  | "expert_paid_twice" // a second payment for a quote that was already paid: a person refunds it
  | "expert_not_open" // paid for a request that is closed or gone: a person refunds it
  | "failed"; // a database error: the caller answers with an error so Stripe retries

const Ids = z.object({ org_id: z.uuid(), app_id: z.uuid() });

const idOf = (value: string | { id: string } | null): string | null => (typeof value === "string" ? value : (value?.id ?? null));

// `eventAt` is when the change happened. The webhook passes Stripe's event time; a page that reads the result right after checkout
// passes nothing and gets now.
export async function applyCheckoutSessionWith(deps: ApplyDeps, session: SessionLike, eventAt: Date = new Date()): Promise<ApplyStatus> {
  const ids = Ids.safeParse(session.metadata ?? {});
  if (!ids.success) return "ignored";
  const { org_id: orgId, app_id: appId } = ids.data;
  // Slow payment methods finish later; the event for that is handled by the webhook.
  // A subscription that costs nothing now (a 100%-off code, a trial) says "no_payment_required" and is still a live subscription.
  const settled = session.payment_status === "paid" || (session.mode === "subscription" && session.payment_status === "no_payment_required");
  if (!settled) {
    // A one-time purchase with a 100%-off code never says "paid", so nothing is granted. Not an error to Stripe, but not quiet either.
    if (session.payment_status === "no_payment_required") deps.log(`[billing] ATTENTION: checkout ${session.id} needs no payment (a 100%-off code?) and is not granted for mode ${session.mode}`);
    return "waiting";
  }

  const item = session.metadata?.item ?? "";

  if (session.mode === "subscription") {
    const subscriptionId = idOf(session.subscription);
    if (!subscriptionId) return "ignored";
    // Read the subscription as it is NOW, so we never apply the older copy that an event carries.
    const subscription = await deps.retrieveSubscription(subscriptionId);
    return applySubscriptionWith(deps, subscription, eventAt, { orgId, appId });
  }

  const paymentRef = idOf(session.payment_intent);
  // The payment id is what makes "the same payment twice" one row. Without it there is nothing safe to key on.
  if (!paymentRef || session.amount_total === null) return "ignored";

  if (item === "fix_pack") {
    const result = await deps.grantFixPack({ orgId, appId, sourceRef: paymentRef, amountCents: session.amount_total, currency: session.currency ?? "usd" });
    if (result.errorCode) {
      deps.log(`[billing] fix pack not granted: session=${session.id} code=${result.errorCode}`);
      return "failed";
    }
    return "granted";
  }

  if (item === "expert") {
    const requestId = session.metadata?.request_id;
    if (!requestId) return "ignored";
    const result = await deps.markExpertPaid({ orgId, requestId, paymentRef, amountCents: session.amount_total });
    // SWB04: what was paid is not the quote. We change nothing and say so loudly: a person decides (refund or fix the quote).
    if (result.errorCode === "SWB04") {
      deps.log(`[billing] expert payment does not match the quote: session=${session.id} request=${requestId}`);
      return "amount_mismatch";
    }
    if (result.errorCode) {
      deps.log(`[billing] expert payment not recorded: session=${session.id} code=${result.errorCode}`);
      return "failed";
    }
    if (result.data === "paid") return "expert_paid";
    if (result.data === "already_paid") return "already_applied";
    if (result.data === "paid_twice" || result.data === "not_open") {
      deps.log(`[billing] expert payment can't be used: session=${session.id} request=${requestId} result=${result.data}`);
      return result.data === "paid_twice" ? "expert_paid_twice" : "expert_not_open";
    }
    return "failed";
  }

  return "ignored";
}

// `ids` is for the checkout path, which already has them from the session; a webhook event for a subscription reads them
// from the subscription's own metadata (checkout puts them there).
export async function applySubscriptionWith(
  deps: ApplyDeps,
  subscription: SubscriptionLike,
  eventAt: Date,
  ids?: { orgId: string; appId: string },
): Promise<ApplyStatus> {
  let orgId = ids?.orgId;
  let appId = ids?.appId;
  if (!orgId || !appId) {
    const parsed = Ids.safeParse(subscription.metadata ?? {});
    if (!parsed.success) return "ignored";
    orgId = parsed.data.org_id;
    appId = parsed.data.app_id;
  }

  const item = subscription.items.data[0];
  if (!item) return "ignored";

  const result = await deps.syncGuardian({
    orgId,
    appId,
    subscriptionRef: subscription.id,
    providerStatus: subscription.status,
    periodEnd: new Date(item.current_period_end * 1000).toISOString(),
    // Either one means "ends at the end of the period". Reading only the flag missed cancels made in the customer portal.
    cancelAtPeriodEnd: subscription.cancel_at_period_end || subscription.cancel_at != null,
    eventAt: eventAt.toISOString(),
  });

  // SWB03: this app already has a live Guardian (two checkouts in two tabs). The first one stays; this one is canceled and refunded.
  if (result.errorCode === "SWB03") {
    try {
      const { refunded } = await deps.cancelDuplicate(subscription.id);
      deps.log(`[billing] duplicate guardian canceled: subscription=${subscription.id} refunded=${refunded}`);
      // Never report success when the customer may still have paid for nothing.
      return refunded ? "duplicate_canceled" : "duplicate_canceled_no_refund";
    } catch (error) {
      // Not canceled: the caller must answer with an error so the event is tried again, and a person should look at the logs.
      deps.log(`[billing] could not cancel a duplicate guardian: subscription=${subscription.id} error=${error instanceof Error ? error.name : "unknown"}`);
      return "failed";
    }
  }
  if (result.errorCode) {
    deps.log(`[billing] guardian not synced: subscription=${subscription.id} code=${result.errorCode}`);
    return "failed";
  }
  if (result.data === "created" || result.data === "updated" || result.data === "stale" || result.data === "ignored") {
    deps.log(`[billing] guardian synced: subscription=${subscription.id} result=${result.data}`);
    return result.data;
  }
  return "failed";
}
