// The real deps of the webhook: the admin client (Stripe has no signed-in user) and the Stripe client.
import "server-only";
import { env } from "@/env";
import { inngest } from "@/inngest/client";
import { guardianPastDue } from "@/inngest/events";
import { pastDueKey } from "@/lib/billing/dunning-core";
import { applyCheckoutSession, applySubscription } from "@/lib/billing/apply";
import { getStripe } from "@/lib/billing/stripe";
import { classifyVerifyError, type InboxResult, handleWebhookWith, type WebhookDeps, WebhookNotConfiguredError, type WebhookResult } from "@/lib/billing/webhook-core";
import { createAdminClient } from "@/lib/supabase/admin";

const PROVIDER = "stripe";
const server = () => createAdminClient().schema("server");

// A database error becomes an error WITHOUT the database's message (it can quote row data). Only the code is kept.
class DatabaseError extends Error {
  code: string;

  constructor(operation: string, code: string | undefined) {
    super(`${operation} failed (code ${code ?? "unknown"})`);
    this.name = "DatabaseError";
    this.code = code ?? "unknown";
  }
}

const isInbox = (value: unknown): value is InboxResult => value === "new" || value === "retry" || value === "duplicate";

const DISPUTE_RESULTS = ["disputed", "restored", "expired", "refunded", "unchanged", "missing"] as const;
const isDisputeResult = (value: unknown): value is (typeof DISPUTE_RESULTS)[number] => DISPUTE_RESULTS.some((result) => result === value);

const deps: WebhookDeps = {
  verify(body, signature) {
    const secret = env.STRIPE_WEBHOOK_SECRET;
    if (!secret) throw new WebhookNotConfiguredError();
    // Throws on a wrong signature, a changed body or a timestamp that is too old (Stripe's default tolerance is 5 minutes).
    try {
      return getStripe().webhooks.constructEvent(body, signature, secret);
    } catch (error) {
      throw classifyVerifyError(error);
    }
  },
  async beginEvent(eventId, type) {
    const { data, error } = await server().rpc("begin_billing_event", { p_provider: PROVIDER, p_event_id: eventId, p_type: type });
    if (error) throw new DatabaseError("begin_billing_event", error.code);
    if (!isInbox(data)) throw new DatabaseError("begin_billing_event", "bad_answer");
    return data;
  },
  async finishEvent(eventId, status, orgId, note) {
    const { error } = await server().rpc("finish_billing_event", {
      p_provider: PROVIDER,
      p_event_id: eventId,
      p_status: status,
      ...(orgId ? { p_org_id: orgId } : {}),
      ...(note ? { p_error: note } : {}),
    });
    if (error) throw new DatabaseError("finish_billing_event", error.code);
  },
  applyCheckoutSession,
  applySubscription,
  async appExists(orgId, appId) {
    const { data, error } = await createAdminClient().from("apps").select("id").eq("id", appId).eq("org_id", orgId).maybeSingle();
    if (error) throw new DatabaseError("read app", error.code);
    return data !== null;
  },
  async paymentIntentMetadata(paymentIntentId) {
    const intent = await getStripe().paymentIntents.retrieve(paymentIntentId);
    return intent.metadata;
  },
  async revokeEntitlement(orgId, sourceRef) {
    const { data, error } = await server().rpc("revoke_entitlement", { p_org_id: orgId, p_provider: PROVIDER, p_source_ref: sourceRef, p_reason: "refund" });
    if (error) throw new DatabaseError("revoke_entitlement", error.code);
    return data === true;
  },
  async entitlementExists(orgId, sourceRef) {
    const { data, error } = await createAdminClient().from("entitlements").select("id").eq("org_id", orgId).eq("provider", PROVIDER).eq("source_ref", sourceRef).maybeSingle();
    if (error) throw new DatabaseError("read entitlement", error.code);
    return data !== null;
  },
  async retrieveDispute(disputeId) {
    const dispute = await getStripe().disputes.retrieve(disputeId);
    return { status: dispute.status };
  },
  async setDisputeState(orgId, sourceRef, state) {
    const { data, error } = await server().rpc("set_dispute_state", { p_org_id: orgId, p_provider: PROVIDER, p_source_ref: sourceRef, p_state: state });
    if (error) throw new DatabaseError("set_dispute_state", error.code);
    if (!isDisputeResult(data)) throw new DatabaseError("set_dispute_state", "bad_answer");
    return data;
  },
  async notifyPastDue(data) {
    // The same id again (Stripe retries, or a second "updated" while past_due) is dropped by Inngest.
    await inngest.send(guardianPastDue.create(data, { id: pastDueKey(data.subscriptionId, data.periodEnd) }));
  },
  log: { info: (message) => console.info(message), warn: (message) => console.warn(message), error: (message) => console.error(message) },
};

export const handleWebhook = (input: { body: string; signature: string | null }): Promise<WebhookResult> => handleWebhookWith(deps, input);
