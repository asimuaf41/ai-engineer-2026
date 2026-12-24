// What we sell in Stripe, written once. The setup script (scripts/stripe-setup.ts) creates exactly this, checkout looks prices up by
// `lookupKey`, and a test checks the amounts against src/lib/pricing.ts so the page and Stripe can't drift apart.
// No imports on purpose: tests and the setup script load it without any server code.

// The Stripe API version our code reads. stripe.ts pins the client to it, and the webhook warns when an event was made with another one.
export const STRIPE_API_VERSION = "2026-12-16.endive" as const;

export type CatalogItem = "fix_pack" | "guardian_month" | "guardian_year";

// Fixed product ids: the setup script asks Stripe for "this id" instead of searching (search lags a few seconds behind writes).
export const PRODUCTS = {
  fix_pack: { id: "shipwright_fix_pack", name: "Shipwright Fix Pack" },
  guardian: { id: "shipwright_guardian", name: "Shipwright Guardian" },
} as const;

export type CatalogEntry = {
  lookupKey: string;
  // The id of the plan in src/lib/pricing.ts.
  planId: "fix_pack" | "guardian";
  product: keyof typeof PRODUCTS;
  mode: "payment" | "subscription";
  interval: "month" | "year" | null;
  unitAmountCents: number;
  currency: "usd";
};

// `_v1`: a Stripe price can't be edited. A new amount is a new key (`_v2`) and a new price, never a change to these.
export const CATALOG = {
  fix_pack: { lookupKey: "fix_pack_v1", planId: "fix_pack", product: "fix_pack", mode: "payment", interval: null, unitAmountCents: 14900, currency: "usd" },
  guardian_month: { lookupKey: "guardian_month_v1", planId: "guardian", product: "guardian", mode: "subscription", interval: "month", unitAmountCents: 3900, currency: "usd" },
  // 2 months free: 10 x the monthly price.
  guardian_year: { lookupKey: "guardian_year_v1", planId: "guardian", product: "guardian", mode: "subscription", interval: "year", unitAmountCents: 39000, currency: "usd" },
} as const satisfies Record<CatalogItem, CatalogEntry>;

export const CATALOG_ITEMS = Object.keys(CATALOG) as CatalogItem[];
