// The Stripe client. This is the ONLY file in the app that imports "stripe": everything else gets the client from getStripe() and the
// types from the exports below. If we move to another payment provider, this is where the change starts.
import "server-only";
import Stripe from "stripe";
import { env } from "@/env";
import { STRIPE_API_VERSION } from "@/lib/billing/catalog";

export type StripeClient = Stripe;
export type CheckoutSession = Stripe.Checkout.Session;
export type Subscription = Stripe.Subscription;
export type StripePrice = Stripe.Price;

let client: Stripe | undefined;

// One client for the whole process, made on first use (so importing this file never needs a key, and tests and builds stay quiet).
// The key is checked by the env schema at boot; a missing key stops the app there, not here.
export function getStripe(): Stripe {
  client ??= new Stripe(env.STRIPE_SECRET_KEY, {
    // Pinned: Stripe changes shapes between API versions, and our code reads the 2026-12-16 ones.
    apiVersion: STRIPE_API_VERSION,
    // A network blip is retried twice. Safe: the SDK sends an idempotency key with every retried POST.
    maxNetworkRetries: 2,
    // One call may not hang for the default 80 seconds. (The webhook's own 8-second clock is in webhook-core.ts; with retries one call can still
    // take longer than this, which is why that clock exists.)
    timeout: 6000,
    appInfo: { name: "Shipwright" },
  });
  return client;
}

// Stripe's errors carry a type name; we log that name only, never the message (it can quote request data).
export const stripeErrorName = (error: unknown): string => (error instanceof Error ? error.name : "unknown");
