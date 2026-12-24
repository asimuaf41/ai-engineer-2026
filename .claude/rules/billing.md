---
paths: ["apps/shipwright/src/lib/billing/**", "apps/shipwright/src/components/billing/**", "apps/shipwright/src/app/api/billing/**", "apps/shipwright/tests/billing/**", "apps/shipwright/scripts/stripe-*.ts", "apps/shipwright/src/inngest/functions/sweep.ts", "supabase/migrations/*billing*"]
---

# billing rules (Stripe, plans and the two doors)

Why: a mistake here takes money and gives nothing, or gives a paid plan for free, and often nobody notices. See ADR 0023. Hook rule 21 enforces
who may talk to Stripe and that the app only uses the gated doors.

## Remember (Day 21)

1. **Notes → draft → event table (twice? late?) → state table → pre-mortem → run.**
2. **The webhook is the truth, the redirect is a hint.** Two doors, one idempotent function.
3. **Prices come from Stripe or your database.** Never from the browser.
4. **Raw body first, signature second, JSON last.**
5. **Every "do" needs an "undo":** refund, cancel, dispute.
6. **Check plans in one place** (the doors), not with `plan ===` everywhere.
7. **Name things by meaning, not by vendor** (`source_ref`, not `stripe_id`).
8. **Write new API details yourself.** AI answers often use old Stripe fields.

## The webhook route (`/api/billing/webhook`)

- `export const runtime = "nodejs"` and `maxDuration = 10`. The work is stopped at 8 s, so there is time to record "failed". No AI calls, no emails.
- Read the **raw text** (`request.text()`) and check the signature on it before anything parses it. `proxy.ts` skips this route.
- **400** = missing or bad signature. **200** = done, a duplicate, or not ours. **500 only for a real failure** (database, Stripe, our own secret missing,
  out of time, a known event we can't read): Stripe then sends it again. Every write must be safe to repeat.
- **Disputes:** a Fix Pack is `disputed` (paused, not for sale) while the bank decides, then restored (won) or `refunded` (lost). We act on the
  status Stripe has **now**, never the event's copy, and `refunded` never comes back. Guardian and Expert disputes are flagged for a person.
- **Payment-failed emails:** `past_due` sends `billing/guardian.past_due` (id `pastdue-<subId>-<periodEnd>`). Email 1 now, email 2 after 3 days,
  both checked at send time. One claim row and one Resend key per person and step; the reminder's key has `-2`.
- Logs carry ids and status words, never the payload. Not every `ignored` result is flagged for a person, so if a payment seems missing, check the
  event's row and Stripe.

## Database codes (from the billing migration)

| SQLSTATE | Means | The app |
|----------|-------|---------|
| `SWB01` | the app's plan does not include this | `needs_plan`, the paywall |
| `SWB02` | audit limit reached | `audit_limit`, with the next date |
| `SWB03` | this app already has a live Guardian from **another** subscription | the new subscription is canceled and refunded |
| `SWB04` | the Expert payment is not the quote | nothing changes, a person looks |
| `SWB05` | an app with a running paid plan or unfinished paid Expert work is being deleted | Disconnect GitHub is refused, nothing is removed |

## Stripe facts and keys

- **Lookup keys are versioned.** A Stripe price can't be edited: a new amount is a new key (`fix_pack_v1` → `fix_pack_v2`) and a new price in
  `lib/billing/catalog.ts`. Never edit a price.
- **A pending cancel can show as `cancel_at` or `cancel_at_period_end`.** Read both. Every field we read is listed in `lib/billing/stripe-fields.ts`.
- **Test keys only in Preview, live keys only in Production.** Each place has its own webhook secret.
- Proof for a change here: `pnpm --filter shipwright test:unit` and `test:billing-db` (the row must change, "200" is not enough).
