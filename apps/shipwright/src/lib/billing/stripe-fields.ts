// Every field we READ from Stripe, in one list (the Day 21 "reality check"). stripe-fields.test.ts fails when a webhook schema and this list
// disagree, so a new read has to be written down here first. Pure data: tests load it.
//
// `changed` is filled only where Stripe's changelog or our own real events say the field behaves differently than older code expects.
// Nothing here changed IN 2026-12-16.endive itself (we checked that version's changelog titles): the changes below are older.
export type StripeField = {
  object: "event" | "checkout.session" | "subscription" | "charge" | "dispute" | "payment_intent" | "invoice" | "price" | "billing_portal.session" | "customer";
  field: string;
  readIn: string;
  changed?: { since: string; note: string; source: string };
};

const FLEXIBLE = {
  since: "flexible billing mode (helpers from 2025-07-30.basil)",
  note: "A pending cancel can set cancel_at and leave cancel_at_period_end false. Read both.",
  source: "https://docs.stripe.com/changelog/basil/2025-07-30/cancel-at-enums.md",
};

const read = (object: StripeField["object"], readIn: string, ...fields: string[]): StripeField[] => fields.map((field) => ({ object, field, readIn }));

export const STRIPE_FIELDS: StripeField[] = [
  ...read("event", "webhook-core.ts", "id", "type", "created", "api_version", "data.object"),

  ...read("checkout.session", "webhook-core.ts, apply-core.ts", "id", "mode", "payment_status", "payment_intent", "subscription", "amount_total", "currency", "metadata"),
  ...read("checkout.session", "checkout.ts", "url"),

  ...read("subscription", "webhook-core.ts, apply-core.ts", "id", "status", "metadata"),
  { object: "subscription", field: "cancel_at_period_end", readIn: "webhook-core.ts, apply-core.ts", changed: FLEXIBLE },
  { object: "subscription", field: "cancel_at", readIn: "webhook-core.ts, apply-core.ts", changed: FLEXIBLE },
  {
    object: "subscription",
    field: "items.data[].current_period_end",
    readIn: "webhook-core.ts, apply-core.ts",
    changed: {
      since: "2025-03-31.basil",
      note: "Moved from the subscription to its items (a breaking change).",
      source: "https://docs.stripe.com/changelog/basil/2025-03-31/deprecate-subscription-current-period-start-and-end.md",
    },
  },
  ...read("subscription", "apply.ts (duplicate refund)", "latest_invoice"),

  ...read("invoice", "apply.ts (duplicate refund)", "payments.data[].payment.type", "payments.data[].payment.payment_intent"),
  ...read("charge", "webhook-core.ts", "id", "refunded", "payment_intent"),
  ...read("dispute", "webhook-core.ts", "id", "status", "payment_intent"),
  ...read("payment_intent", "webhook.ts", "metadata"),
  ...read("price", "checkout.ts, scripts/stripe-setup.ts", "id"),
  ...read("price", "scripts/stripe-setup.ts", "active", "unit_amount", "currency", "recurring.interval", "product"),
  ...read("customer", "checkout.ts", "id"),
  ...read("billing_portal.session", "portal.ts", "url"),
];

// Exists on the subscription in 2026-12-16.endive and NOT read by us: collection_details.requires_attention (an invoice that could not be
// finalized while the status stays "active"). Listed so it is a known gap, not an unknown one.
export const NOT_READ = ["subscription.collection_details.requires_attention"] as const;
