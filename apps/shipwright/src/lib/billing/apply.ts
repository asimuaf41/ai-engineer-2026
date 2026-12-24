// The real version of apply-core: the admin client (a webhook has no signed-in user) and the Stripe client.
// Every database call passes the org id, and the database checks it again.
import "server-only";
import { type ApplyDeps, type ApplyStatus, applyCheckoutSessionWith, applySubscriptionWith, type DbResult, type SessionLike, type SubscriptionLike } from "@/lib/billing/apply-core";
import { getStripe } from "@/lib/billing/stripe";
import { createAdminClient } from "@/lib/supabase/admin";

const server = () => createAdminClient().schema("server");

const PROVIDER = "stripe";

const result = <T>(response: { data: T | null; error: { code?: string } | null }): DbResult<T> => ({
  data: response.data,
  errorCode: response.error ? (response.error.code ?? "unknown") : null,
});

const stripeCode = (error: unknown): string | null => (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : null);

// true = the payment is refunded now (or already was); false = there was no payment to refund.
async function refundLatestPayment(subscriptionId: string): Promise<boolean> {
  const stripe = getStripe();
  const subscription = await stripe.subscriptions.retrieve(subscriptionId);
  const invoiceId = typeof subscription.latest_invoice === "string" ? subscription.latest_invoice : (subscription.latest_invoice?.id ?? null);
  if (!invoiceId) return false;
  // `payments` is not part of an invoice unless we ask for it.
  const invoice = await stripe.invoices.retrieve(invoiceId, { expand: ["payments"] });
  const payment = invoice.payments?.data.find((item) => item.payment.type === "payment_intent");
  const intent = payment?.payment.payment_intent;
  const intentId = typeof intent === "string" ? intent : (intent?.id ?? null);
  if (!intentId) return false;
  try {
    // The same key for the same payment: a retry of this whole step can never refund twice.
    await stripe.refunds.create({ payment_intent: intentId }, { idempotencyKey: `duplicate-guardian-refund-${intentId}` });
  } catch (error) {
    // The key lives 24 hours. A retry after that finds the payment already refunded, which is exactly what we wanted.
    if (stripeCode(error) !== "charge_already_refunded") throw error;
  }
  return true;
}

const deps: ApplyDeps = {
  async grantFixPack(args) {
    return result(
      await server().rpc("grant_fix_pack", {
        p_org_id: args.orgId,
        p_app_id: args.appId,
        p_provider: PROVIDER,
        p_source_ref: args.sourceRef,
        p_amount_cents: args.amountCents,
        p_currency: args.currency,
      }),
    );
  },
  async markExpertPaid(args) {
    return result(
      await server().rpc("mark_expert_paid", {
        p_org_id: args.orgId,
        p_request_id: args.requestId,
        p_payment_ref: args.paymentRef,
        p_amount_cents: args.amountCents,
      }),
    );
  },
  async syncGuardian(args) {
    return result(
      await server().rpc("sync_guardian", {
        p_org_id: args.orgId,
        p_app_id: args.appId,
        p_provider: PROVIDER,
        p_subscription_ref: args.subscriptionRef,
        p_provider_status: args.providerStatus,
        p_period_end: args.periodEnd,
        p_cancel_at_period_end: args.cancelAtPeriodEnd,
        p_event_at: args.eventAt,
      }),
    );
  },
  retrieveSubscription: (id) => getStripe().subscriptions.retrieve(id),
  async cancelDuplicate(subscriptionId) {
    // Money back first, then stop the billing. If we crash between the two, the retry sees the payment already refunded and
    // cancels. (Cancel first would be worse: a retry could find a subscription that looks canceled and never refund.)
    const refunded = await refundLatestPayment(subscriptionId);
    const stripe = getStripe();
    const current = await stripe.subscriptions.retrieve(subscriptionId);
    if (current.status !== "canceled") await stripe.subscriptions.cancel(subscriptionId, { prorate: true, invoice_now: false });
    return { refunded };
  },
  log: (message) => console.warn(message),
};

// Stripe's own objects fit these shapes, and so does what the webhook parsed from an event.
export const applyCheckoutSession = (session: SessionLike, eventAt?: Date): Promise<ApplyStatus> => applyCheckoutSessionWith(deps, session, eventAt);

// `eventAt`: the time of the Stripe event that carried this subscription (event.created). The database ignores an event older than
// the newest one it applied.
export const applySubscription = (subscription: SubscriptionLike, eventAt: Date): Promise<ApplyStatus> => applySubscriptionWith(deps, subscription, eventAt);
