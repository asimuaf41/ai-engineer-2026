// The parts of checkout that need no server and no Stripe: the input, the Stripe session parameters, the idempotency key and the
// price cache. Tests load this file directly (no `@/` imports, no server-only).
import { z } from "zod";

export const CHECKOUT_ITEMS = ["fix_pack", "guardian_month", "guardian_year", "expert"] as const;
export type CheckoutItem = (typeof CHECKOUT_ITEMS)[number];

// The browser sends only WHICH thing and for WHICH app. There is no amount field, and Zod drops any extra key a modified browser adds.
export const CheckoutInput = z
  .object({ appId: z.uuid(), item: z.enum(CHECKOUT_ITEMS), requestId: z.uuid().optional() })
  .refine((value) => value.item !== "expert" || value.requestId !== undefined, { path: ["requestId"], message: "requestId is required for expert" });
export type CheckoutInput = z.infer<typeof CheckoutInput>;

export type CheckoutError =
  | "bad_request"
  | "not_found"
  | "admins_only"
  | "already_guardian"
  | "already_paid"
  | "not_quoted"
  | "price_missing"
  | "payment_unavailable";
export type CheckoutResult = { url: string } | { error: CheckoutError };

// What goes in the Stripe session line: a price made by the setup script, or (Expert only) an amount from OUR database.
export type CheckoutLine =
  | { price: string; quantity: 1 }
  | { price_data: { currency: "usd"; unit_amount: number; product_data: { name: string } }; quantity: 1 };

export type SessionParams = {
  mode: "payment" | "subscription";
  customer: string;
  line_items: CheckoutLine[];
  client_reference_id: string;
  metadata: Record<string, string>;
  payment_intent_data?: { metadata: Record<string, string> };
  subscription_data?: { metadata: Record<string, string> };
  success_url: string;
  cancel_url: string;
  allow_promotion_codes: true;
};

export function buildSessionParams(input: {
  item: CheckoutItem;
  orgId: string;
  appId: string;
  slug: string;
  requestId?: string;
  customerRef: string;
  line: CheckoutLine;
  // The site's own address (SITE.url), never a header from the request.
  origin: string;
}): SessionParams {
  const metadata: Record<string, string> = { org_id: input.orgId, app_id: input.appId, item: input.item };
  if (input.requestId) metadata.request_id = input.requestId;

  const page = `${input.origin.replace(/\/$/, "")}/o/${input.slug}/apps/${input.appId}/billing`;
  const isSubscription = input.item === "guardian_month" || input.item === "guardian_year";
  return {
    mode: isSubscription ? "subscription" : "payment",
    customer: input.customerRef,
    line_items: [input.line],
    client_reference_id: input.orgId,
    metadata,
    // The webhook may get the payment or the subscription alone, so the same facts ride on both.
    ...(isSubscription ? { subscription_data: { metadata } } : { payment_intent_data: { metadata } }),
    // Stripe fills in {CHECKOUT_SESSION_ID} itself, so it must stay unescaped.
    success_url: `${page}?checkout={CHECKOUT_SESSION_ID}`,
    cancel_url: page,
    allow_promotion_codes: true,
  };
}

const BUCKET_MS = 10 * 60 * 1000;

// A double click (or a retry) inside the same 10 minutes gets the same key, so Stripe returns the same session.
// The request id is part of the key: two different Expert quotes on one app are different sessions and must not share a key.
export function idempotencyKey(input: { userId: string; appId: string; item: CheckoutItem; requestId?: string; nowMs: number }): string {
  const request = input.requestId ? `-${input.requestId}` : "";
  return `checkout-${input.userId}-${input.appId}-${input.item}${request}-${Math.floor(input.nowMs / BUCKET_MS)}`;
}

// The Expert price. Everything here comes from the database row, never from the browser. `row` is null when the request isn't
// in this workspace.
export type ExpertRow = { org_id: string; app_id: string | null; status: string; quote_cents: number | null; paid_at: string | null };

export function expertAmount(row: ExpertRow | null, ctx: { orgId: string; appId: string }): { cents: number } | { error: CheckoutError } {
  if (!row || row.org_id !== ctx.orgId) return { error: "not_found" };
  // A request tied to another app can't be paid from this one.
  if (row.app_id !== null && row.app_id !== ctx.appId) return { error: "not_found" };
  if (row.paid_at !== null) return { error: "already_paid" };
  if (row.status !== "quoted" || row.quote_cents === null) return { error: "not_quoted" };
  return { cents: row.quote_cents };
}

// Looking a price up costs a network call, and prices change about never. Only found prices are kept; a missing one is asked again.
export function createPriceCache(ttlMs = 5 * 60 * 1000, clock: () => number = Date.now) {
  const kept = new Map<string, { id: string; at: number }>();
  return {
    async get(lookupKey: string, load: () => Promise<string | null>): Promise<string | null> {
      const hit = kept.get(lookupKey);
      if (hit && clock() - hit.at < ttlMs) return hit.id;
      const id = await load();
      if (id) kept.set(lookupKey, { id, at: clock() });
      return id;
    },
  };
}
