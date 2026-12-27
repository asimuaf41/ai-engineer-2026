# 0023 — Billing: hosted Stripe, per-app entitlements, a webhook inbox

Date: 2026-12-24 · Status: Accepted

ADR 0022 covers the billing screens. This one records how money becomes access, what we turned down, and what comes next.

## Context

Shipwright sells a Fix Pack (once, one app, 30 days), Guardian (monthly or yearly, one app) and quoted Expert work. Payment news arrives by webhook:
late, twice, out of order or not at all. Fixes and push audits cost real money (AI), so a wrong "yes" is as bad as a wrong "no". We are in Pakistan and
testing in Stripe's test mode.

## Decision

- **Stripe hosted Checkout and the Customer Portal.** The card never touches our server, and cancel, card update and invoices are Stripe's pages.
- **Per-app entitlements, checked by two database doors** (`server.gated_start_fix`, `server.gated_queue_scan`). `orgs.plan` is for display only.
- **A webhook inbox, unique refs and idempotency keys:** a finished event is not handled again and every write is safe to repeat, one payment makes one row, a double click makes one Checkout session.
- **A provider-neutral schema** (`provider` + `source_ref`, no `stripe_*` columns). Only `lib/billing/stripe.ts` imports the Stripe SDK.
- **The app never sells.** The phone shows the plan; the web sells it.

## Alternatives we turned down

- **Embedded Checkout or Elements:** later, if conversion data asks.
- **A plan column checked in code:** the checks spread and drift apart.
- **Stripe as the only source of truth, no local table:** slow, rate limited, and a Stripe outage locks founders out.
- **In-app purchase:** the store's cut and its rules.
- **A merchant of record:** a good option for going live from Pakistan; revisit before launch.

## Consequences

- **Day 22 adds cost per plan to the dashboard.**
- **Day 25 push audits use `gated_queue_scan` with trigger `'push'`.**
- **Day 26 the mobile app reads the plan from the API.**
- **Fix Packs end by time, not by an event.** Access already checks the date; the sweeper writes `expired` down every 10 minutes.
- **Left to a person:** Guardian refunds, a refunded Expert payment, a second Expert payment, and Guardian or Expert disputes. A Fix Pack is
  handled by itself: paused while disputed, restored when won, taken back when lost or fully refunded.
- **Failed renewals** get two emails from us (now, and 3 days later if still unpaid), once Resend is set up. Until then Stripe's own failed-payment emails stay ON; after that, switch them off (test and live mode).
- **A lost webhook** would leave Guardian on for ever, so a daily job (`reconcile-guardian`) asks Stripe about every Guardian whose period ended
  more than a day ago and applies the answer. An error changes nothing. In the Dashboard, a subscription whose retries all fail must be **canceled
  or marked unpaid**, never left past-due: that would keep access on.
- **Guard rails:** hook rule 21, `.claude/rules/billing.md`, and contract tests that read the row after real Stripe events.
