# 0022: Billing screens (Day 21, part F)

## Decision
One billing page per app (`/o/<slug>/apps/<appId>/billing`), a paywall sheet that opens when "Fix it" answers `needs_plan`, an Expert
request box, and real buy buttons on `/pricing` that go through `/billing/start`.

## Why it looks like this
- **The server component reads the plan itself** (`getAppBilling`, as the signed-in person). No fetch to our own API. A failed read is an
  error card, never a guessed "free": a wrong paywall for someone who paid is worse than an error.
- **All prices come from `src/lib/pricing.ts`.** A test fails if a price is typed into a billing component, and another checks the yearly
  price against Stripe's catalog.
- **"Confirming your payment" asks Stripe, not the address bar.** `confirmCheckout` retrieves the session with our secret key, checks its
  `org_id` AND `app_id` match this page, then applies it (safe to repeat, so it can race the webhook). The page asks every 2 s, at most 15 times.
- **Plans are per app.** The customer portal must not offer plan switching (set once in the Stripe Dashboard, test and live separately).
- **Only owners and admins buy, request a quote or pay.** Members see the plan and "Ask an admin to upgrade". The server checks again.
- **`/billing/start`** never starts a purchase. It sends you to the right app's billing page (or a picker); a purchase always needs a click.
- **The paywall is a Radix dialog** (Escape, focus trap, focus return) drawn with Motion; with "reduce motion" it only fades.
- **Dates**: a fixed UTC form on the server and first paint, then the person's own locale (no hydration mismatch).
- **The early plan check** (`needsPlanForFix`) saves work before a fix; the database gate (`gated_start_fix`) is still the real door.

## Not done
Guardian refunds and lost disputes (documented in the webhook), a payment-confirmation email, Stripe tax and invoices beyond the portal.
