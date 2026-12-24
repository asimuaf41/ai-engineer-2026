// The Stripe webhook, without the server: verify, record once, handle, record the result, answer. (Day 21, Part D.)
// The database and Stripe come in as `deps`, so tests run the real logic with a real signature and no network. The real deps are in webhook.ts.
//
// The one rule behind every choice here: IGNORING a payment is the worst outcome, because nobody notices. So an event we know but can't
// read is an error (500, Stripe retries, and the row says "failed"), and only events that are really not ours are quietly "ignored".
// Logs carry the event id, type, status and org id. Never the payload: it holds emails and addresses.
import { z } from "zod";
import { type ApplyStatus, type SessionLike, type SubscriptionLike } from "./apply-core.ts";
import { STRIPE_API_VERSION } from "./catalog.ts";

export type WebhookEvent = {
  id: string;
  type: string;
  // Seconds, as Stripe sends it.
  created: number;
  api_version?: string | null;
  data: { object: unknown };
};

export type InboxResult = "new" | "retry" | "duplicate";
export type FinalStatus = "processed" | "ignored" | "failed";

export type WebhookDeps = {
  // Checks the signature on the RAW body and returns the event. Throws WebhookNotConfiguredError without a secret; any other throw = bad signature.
  verify(body: string, signature: string): WebhookEvent;
  beginEvent(eventId: string, type: string): Promise<InboxResult>;
  finishEvent(eventId: string, status: FinalStatus, orgId: string | null, note: string | null): Promise<void>;
  // `eventAt`: when Stripe made the event (Stripe's clock, not ours).
  applyCheckoutSession(session: SessionLike, eventAt: Date): Promise<ApplyStatus>;
  applySubscription(subscription: SubscriptionLike, eventAt: Date): Promise<ApplyStatus>;
  appExists(orgId: string, appId: string): Promise<boolean>;
  paymentIntentMetadata(paymentIntentId: string): Promise<Record<string, string>>;
  revokeEntitlement(orgId: string, sourceRef: string): Promise<boolean>;
  entitlementExists(orgId: string, sourceRef: string): Promise<boolean>;
  // The dispute as Stripe has it NOW (the event's copy may be old).
  retrieveDispute(disputeId: string): Promise<{ status: string }>;
  setDisputeState(orgId: string, sourceRef: string, state: "open" | "won" | "lost"): Promise<"disputed" | "restored" | "expired" | "refunded" | "unchanged" | "missing">;
  // Starts the "payment failed" emails.
  notifyPastDue(data: { orgId: string; appId: string; subscriptionId: string; periodEnd: string }): Promise<void>;
  log: { info(message: string): void; warn(message: string): void; error(message: string): void };
};

export class WebhookNotConfiguredError extends Error {
  constructor() {
    super("STRIPE_WEBHOOK_SECRET is not set");
    this.name = "WebhookNotConfiguredError";
  }
}

// An error whose message we wrote ourselves, so it is safe to store on the inbox row. Every OTHER error is stored as its name and code only:
// a Stripe or database message can quote request data (emails, addresses).
export class SafeFailure extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SafeFailure";
  }
}

// A known event whose shape we can't read. The message never contains the payload.
export class UnreadableEventError extends SafeFailure {
  constructor(type: string) {
    super(`could not read a ${type} event`);
    this.name = "UnreadableEventError";
  }
}

export class BadSignatureError extends Error {
  constructor() {
    super("bad signature");
    this.name = "BadSignatureError";
  }
}

// Stripe's own "this is not signed by us" error becomes ours. Anything else thrown while verifying (a broken client, a bug) stays itself,
// so it is a 500 and not a misleading 400.
export function classifyVerifyError(error: unknown): Error {
  const marker = typeof error === "object" && error !== null ? ("type" in error ? error.type : "name" in error ? error.name : null) : null;
  if (marker === "StripeSignatureVerificationError") return new BadSignatureError();
  return error instanceof Error ? error : new Error("verify failed");
}

// How long the work may take. The route answers within 10 s (maxDuration), so we stop at 8 s and still get to write "failed" in the inbox.
export const WORK_BUDGET_MS = 8000;

export type WebhookResult = { status: number; body: { ok: true } | { error: "bad_signature" | "webhook_failed" | "not_configured" } };

type Outcome = { final: FinalStatus; orgId: string | null; note?: string };

const Ids = z.object({ org_id: z.uuid(), app_id: z.uuid() });
const IdOrObject = z.union([z.string(), z.object({ id: z.string() })]);
const Metadata = z.record(z.string(), z.string());

export const SessionSchema = z.object({
  id: z.string(),
  mode: z.string(),
  payment_status: z.string(),
  payment_intent: IdOrObject.nullish().transform((value) => value ?? null),
  subscription: IdOrObject.nullish().transform((value) => value ?? null),
  amount_total: z.number().nullish().transform((value) => value ?? null),
  currency: z.string().nullish().transform((value) => value ?? null),
  metadata: Metadata.nullish().transform((value) => value ?? null),
});

export const SubscriptionSchema = z.object({
  id: z.string(),
  status: z.string(),
  // A pending cancel can show in either of these two (see stripe-fields.ts). Both must stay in this schema: what is not listed is dropped.
  cancel_at_period_end: z.boolean(),
  cancel_at: z.number().nullish(),
  metadata: Metadata.nullish().transform((value) => value ?? null),
  // On the items since API 2025-03-31.basil (it used to be on the subscription).
  items: z.object({ data: z.array(z.object({ current_period_end: z.number() })) }),
});

export const DisputeSchema = z.object({
  id: z.string(),
  // "lost" means the money is gone. "won" and "warning_closed" mean we keep it.
  status: z.string(),
  payment_intent: IdOrObject.nullish().transform((value) => value ?? null),
});

export const ChargeSchema = z.object({
  id: z.string(),
  // true only when the WHOLE charge is refunded.
  refunded: z.boolean(),
  payment_intent: IdOrObject.nullish().transform((value) => value ?? null),
});

function read<S extends z.ZodType>(schema: S, event: WebhookEvent): z.output<S> {
  const parsed = schema.safeParse(event.data.object);
  if (!parsed.success) throw new UnreadableEventError(event.type);
  return parsed.data;
}

const idOf = (value: string | { id: string } | null): string | null => (typeof value === "string" ? value : (value?.id ?? null));

// What an apply.ts status means for the inbox row and for Stripe.
function fromApply(deps: WebhookDeps, status: ApplyStatus, orgId: string): Outcome {
  switch (status) {
    case "granted":
    case "expert_paid":
    case "already_applied":
    case "created":
    case "updated":
    case "duplicate_canceled":
      return { final: "processed", orgId };
    case "ignored":
    case "waiting":
    case "stale":
      return { final: "ignored", orgId };
    case "amount_mismatch":
      // The customer already paid, and no retry can fix a wrong amount. Answer 200 so Stripe stops, but mark the row "failed" so it is found.
      deps.log.error(`[billing] ATTENTION: an Expert payment is not the quote (org ${orgId}). Check the customer and refund or fix the quote.`);
      return { final: "failed", orgId, note: "amount_mismatch: the Expert payment is not the quote; a person must look" };
    case "expert_paid_twice":
    case "expert_not_open":
      deps.log.error(`[billing] ATTENTION: an Expert payment can't be used (${status}, org ${orgId}). Refund the customer.`);
      return { final: "failed", orgId, note: `${status}: the customer paid and gets nothing; a person refunds` };
    case "duplicate_canceled_no_refund":
      deps.log.error(`[billing] ATTENTION: a duplicate Guardian was canceled but nothing was refunded (org ${orgId}). Refund the customer by hand.`);
      return { final: "failed", orgId, note: "duplicate guardian canceled, no payment found to refund; a person must look" };
    case "failed":
      // A database or Stripe error in a step. Throwing makes the caller answer 500, so Stripe tries again.
      throw new SafeFailure("a billing step failed (the line above says which)");
  }
}

// The app was deleted before the event arrived. There is nothing to grant (the spec says: ignored), but the customer may have paid for it,
// so this is not quiet: an ATTENTION line and a note on the row, so a person can refund. With a LIVE subscription it is worse: Stripe keeps
// charging until a person cancels it, so the row is "failed" (200 all the same: a retry would change nothing).
function appGone(deps: WebhookDeps, event: WebhookEvent, orgId: string, liveSubscription: string | null = null): Outcome {
  if (liveSubscription) {
    deps.log.error(`[billing] ATTENTION: event=${event.id} type=${event.type} is for an app that no longer exists (org ${orgId}). Cancel subscription ${liveSubscription} in Stripe and refund it.`);
    return { final: "failed", orgId, note: `app no longer exists but ${liveSubscription} is still live; cancel it and refund` };
  }
  deps.log.error(`[billing] ATTENTION: event=${event.id} type=${event.type} is for an app that no longer exists (org ${orgId}). If the customer paid, refund them.`);
  return { final: "ignored", orgId, note: "app no longer exists; if the customer paid, a person refunds" };
}

async function handleSession(deps: WebhookDeps, event: WebhookEvent): Promise<Outcome> {
  const session = read(SessionSchema, event);
  const ids = Ids.safeParse(session.metadata ?? {});
  // A CLI test event, or a session from somewhere else: not ours.
  if (!ids.success) return { final: "ignored", orgId: null };
  const { org_id: orgId, app_id: appId } = ids.data;
  if (!(await deps.appExists(orgId, appId))) return appGone(deps, event, orgId, session.mode === "subscription" ? idOf(session.subscription) : null);
  return fromApply(deps, await deps.applyCheckoutSession(session, new Date(event.created * 1000)), orgId);
}

async function handleSubscription(deps: WebhookDeps, event: WebhookEvent): Promise<Outcome> {
  const subscription = read(SubscriptionSchema, event);
  const ids = Ids.safeParse(subscription.metadata ?? {});
  if (!ids.success) return { final: "ignored", orgId: null };
  const { org_id: orgId, app_id: appId } = ids.data;
  const over = subscription.status === "canceled" || subscription.status === "incomplete_expired";
  if (!(await deps.appExists(orgId, appId))) return appGone(deps, event, orgId, over ? null : subscription.id);
  // event.created is when Stripe made the event. The database ignores an event older than the newest one it has applied.
  const status = await deps.applySubscription(subscription, new Date(event.created * 1000));
  const periodEnd = subscription.items.data[0]?.current_period_end;
  // Only when we really applied it. If this throws, we answer 500 and Stripe sends the event again: applying twice is safe, and the
  // emails have their own "once" (event id and claim row).
  if ((status === "created" || status === "updated") && subscription.status === "past_due" && periodEnd !== undefined) {
    await deps.notifyPastDue({ orgId, appId, subscriptionId: subscription.id, periodEnd: new Date(periodEnd * 1000).toISOString() });
  }
  return fromApply(deps, status, orgId);
}

// Takes a Fix Pack back after its money went back (a refund, or a dispute we lost).
async function takeBackFixPack(deps: WebhookDeps, orgId: string, appId: string | undefined, paymentIntentId: string): Promise<Outcome> {
  if (await deps.revokeEntitlement(orgId, paymentIntentId)) return { final: "processed", orgId };
  // Nothing to revoke. Either it was revoked before (fine), or the app was deleted and the pack went with it, or the money went back BEFORE
  // the Fix Pack was recorded (the "paid" event is still waiting for a retry). In that last case we must not say "done": the late Fix Pack
  // would then stay on for money we no longer have.
  if (await deps.entitlementExists(orgId, paymentIntentId)) return { final: "processed", orgId };
  if (appId && !(await deps.appExists(orgId, appId))) return { final: "ignored", orgId, note: "app no longer exists; nothing to take back" };
  throw new SafeFailure("the money went back before the Fix Pack was recorded; Stripe will send it again");
}

// The org, app and item are on the PaymentIntent (checkout put them there), not on the charge or the dispute.
// A Guardian invoice payment has none of them: orgId is then null.
async function paymentOwner(deps: WebhookDeps, paymentIntentId: string | null) {
  const metadata = paymentIntentId ? await deps.paymentIntentMetadata(paymentIntentId) : {};
  const orgId = z.uuid().safeParse(metadata.org_id);
  return { orgId: orgId.success ? orgId.data : null, appId: metadata.app_id, item: metadata.item };
}

async function handleRefund(deps: WebhookDeps, event: WebhookEvent): Promise<Outcome> {
  const charge = read(ChargeSchema, event);
  // A partial refund keeps the access. Only a full refund takes it back.
  if (!charge.refunded) return { final: "ignored", orgId: null };
  const paymentIntentId = idOf(charge.payment_intent);
  if (!paymentIntentId) return { final: "ignored", orgId: null };

  const { orgId, appId, item } = await paymentOwner(deps, paymentIntentId);
  // Not a payment of ours. A Guardian invoice lands here too, so refunding a Guardian payment does NOT end the subscription
  // (that comes as customer.subscription.deleted).
  if (!orgId) return { final: "ignored", orgId: null };

  if (item === "fix_pack") return takeBackFixPack(deps, orgId, appId, paymentIntentId);
  if (item === "expert") {
    deps.log.error(`[billing] ATTENTION: an Expert payment was refunded (org ${orgId}). Nothing changes by itself: a person decides.`);
    return { final: "ignored", orgId, note: "expert payment refunded; a person decides" };
  }
  return { final: "ignored", orgId };
}

// What Stripe's dispute status means for us. Everything not settled (warnings and reviews too) is "open".
const disputeState = (status: string): "open" | "won" | "lost" =>
  status === "lost" ? "lost" : status === "won" || status === "warning_closed" || status === "prevented" ? "won" : "open";

// A Fix Pack is paused while the bank decides, then restored or taken back. The database applies the rules (a refunded pack never
// comes back), and we tell it the status Stripe has NOW, so a late or repeated event can't undo a newer one.
async function fixPackDispute(deps: WebhookDeps, disputeId: string, orgId: string, appId: string | undefined, paymentIntentId: string): Promise<Outcome> {
  const state = disputeState((await deps.retrieveDispute(disputeId)).status);
  const result = await deps.setDisputeState(orgId, paymentIntentId, state);
  if (result === "missing") {
    if (appId && !(await deps.appExists(orgId, appId))) return { final: "ignored", orgId, note: "app no longer exists; a disputed payment, a person looks" };
    // The pack is not recorded yet. Saying "done" would let the late grant switch it on during the dispute.
    throw new SafeFailure("the dispute came before the Fix Pack was recorded; Stripe will send it again");
  }
  // While it is open a person has a deadline to answer it, so the row stays "failed" (200: a retry would change nothing), where it is found.
  if (state === "open") {
    deps.log.error(`[billing] ATTENTION: a payment is disputed. Answer it in the Stripe dashboard (dispute ${disputeId}, org ${orgId}).`);
    return { final: "failed", orgId, note: `disputed: ${disputeId} (${result}); answer it in Stripe` };
  }
  if (result === "unchanged") return { final: "ignored", orgId };
  return { final: "processed", orgId, note: `dispute ${disputeId}: ${result}` };
}

// A dispute (chargeback) is money the bank may take back. A new one needs a person quickly: Stripe gives a deadline to answer.
async function handleDispute(deps: WebhookDeps, event: WebhookEvent): Promise<Outcome> {
  const dispute = read(DisputeSchema, event);
  const closed = event.type === "charge.dispute.closed";
  const paymentIntentId = idOf(dispute.payment_intent);
  const { orgId, appId, item } = await paymentOwner(deps, paymentIntentId);
  if (orgId && paymentIntentId && item === "fix_pack") return fixPackDispute(deps, dispute.id, orgId, appId, paymentIntentId);

  // Guardian and Expert: nothing changes by itself.
  if (closed && disputeState(dispute.status) !== "lost") return { final: "ignored", orgId: null };
  const what = closed ? "a dispute was LOST. Cancel the plan by hand if it is still on" : "a payment is disputed. Answer it in the Stripe dashboard";
  deps.log.error(`[billing] ATTENTION: ${what} (dispute ${dispute.id}, org ${orgId ?? "unknown"}).`);
  return { final: "failed", orgId, note: `${closed ? "dispute lost" : "disputed"}: ${dispute.id}; a person must look` };
}

async function route(deps: WebhookDeps, event: WebhookEvent): Promise<Outcome> {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      return handleSession(deps, event);
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      return handleSubscription(deps, event);
    case "charge.refunded":
      return handleRefund(deps, event);
    case "charge.dispute.created":
    case "charge.dispute.closed":
      return handleDispute(deps, event);
    default:
      // Stripe sends many types. Not ours: answer 200 and change nothing.
      return { final: "ignored", orgId: null };
  }
}

// What goes on the inbox row. Our own messages as written; anything else only as name and code (see SafeFailure).
function shortMessage(error: unknown): string {
  if (error instanceof SafeFailure) return `${error.name}: ${error.message}`.slice(0, 300);
  if (!(error instanceof Error)) return "unknown error";
  const code = "code" in error && typeof error.code === "string" ? ` (${error.code})` : "";
  return `${error.name}${code}`.slice(0, 300);
}

// Races the work against the clock. If the clock wins we record "failed" and answer 500 while there is still time; the work may go on
// for a moment, which is safe because every write is idempotent.
function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new SafeFailure("took longer than the time budget; Stripe will send it again")), ms);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}

export async function handleWebhookWith(deps: WebhookDeps, input: { body: string; signature: string | null }, budgetMs: number = WORK_BUDGET_MS): Promise<WebhookResult> {
  // 1. Who is asking? The signature is checked on the RAW text, before anything is parsed.
  if (!input.signature) {
    deps.log.warn("[billing] webhook: bad signature");
    return { status: 400, body: { error: "bad_signature" } };
  }
  let event: WebhookEvent;
  try {
    event = deps.verify(input.body, input.signature);
  } catch (error) {
    if (error instanceof WebhookNotConfiguredError) {
      deps.log.error("[billing] webhook: STRIPE_WEBHOOK_SECRET is not set, so every webhook is refused");
      return { status: 500, body: { error: "not_configured" } };
    }
    if (error instanceof BadSignatureError) {
      deps.log.warn("[billing] webhook: bad signature");
      return { status: 400, body: { error: "bad_signature" } };
    }
    // Not "wrong signature" but something broken on our side while checking it. Stripe should try again.
    deps.log.error(`[billing] webhook: could not check the signature (${error instanceof Error ? error.name : "unknown"})`);
    return { status: 500, body: { error: "webhook_failed" } };
  }

  if (event.api_version && event.api_version !== STRIPE_API_VERSION) {
    deps.log.warn(`[billing] webhook event=${event.id} was made with API version ${event.api_version}, our code reads ${STRIPE_API_VERSION}`);
  }

  // 2. Have we seen this event? (Stripe sends at least once, so yes, sometimes.)
  let inbox: InboxResult;
  try {
    inbox = await deps.beginEvent(event.id, event.type);
  } catch (error) {
    deps.log.error(`[billing] webhook event=${event.id} type=${event.type}: could not use the inbox (${error instanceof Error ? error.name : "unknown"})`);
    return { status: 500, body: { error: "webhook_failed" } };
  }
  if (inbox === "duplicate") {
    deps.log.info(`[billing] webhook event=${event.id} type=${event.type} duplicate`);
    return { status: 200, body: { ok: true } };
  }

  // 3. Do the work, then write down how it went.
  let outcome: Outcome;
  try {
    outcome = await withDeadline(route(deps, event), budgetMs);
  } catch (error) {
    deps.log.error(`[billing] webhook event=${event.id} type=${event.type} status=failed (${error instanceof Error ? error.name : "unknown"})`);
    try {
      await deps.finishEvent(event.id, "failed", null, shortMessage(error));
    } catch {
      deps.log.error(`[billing] webhook event=${event.id}: could not record the failure`);
    }
    // 500: Stripe tries again for up to 3 days. Safe, because every write below this line is idempotent.
    return { status: 500, body: { error: "webhook_failed" } };
  }

  try {
    await deps.finishEvent(event.id, outcome.final, outcome.orgId, outcome.note ?? null);
  } catch {
    deps.log.error(`[billing] webhook event=${event.id} type=${event.type}: the work is done but the result was not recorded`);
    return { status: 500, body: { error: "webhook_failed" } };
  }
  deps.log.info(`[billing] webhook event=${event.id} type=${event.type} status=${outcome.final} org=${outcome.orgId ?? "-"}`);
  return { status: 200, body: { ok: true } };
}
