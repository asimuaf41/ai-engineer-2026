# 0021 — Weekly email digest: the one server reader of reports

Date: 2026-12-18 · Status: Accepted

## Context

Founders don't open a dashboard every day. Every Monday each org owner should get one short email: score now vs last week, what Shipwright fixed,
the worst open problem, one link. The report already exists (ADR 0020), but it is read as the signed-in user, and a cron has no user.
A job that runs twice must never send two emails, and a server read must never mix up two orgs.

## Decision

- **Inngest cron, Monday 08:00 UTC** (`digest-weekly`). It lists orgs with an owner who still wants the digest and sends one event per org
  (`digest/org.requested`, ids only). `digest-org` sends one step per owner, so a retry repeats only the owner whose send failed.
- **The admin client, in one place only** (`lib/digest/send.ts`). There is no user to read as, so this is the ONE place that reads reports as the server.
  The org check is ours: only apps whose row says `org_id` = this org are read (`collect.ts`, unit-tested), and only that org's owners get the email
  (the database checks the role in `digest_recipients` and `claim_digest`). Hook rule 20 still blocks the admin client in `lib/report` and `api/v1`.
- **"Never two emails" in three layers:** the event id `digest-<orgId>-<isoWeek>` (Inngest, 24 h), the claim row `digest_sends (org, owner, week)`
  (`'done'` = skip, forever), and Resend's `Idempotency-Key` `digest-<orgId>-<isoWeek>-<userId>` (a half-finished send goes out once).
  Resend forgets a key after 24 h, so a claim left half-finished for 20 hours or more is `'stale'`: never sent again, counted in the log for a person to check.
  A 409 "same key, different body" means the first try went out, so it counts as sent.
- **Resend** (`resend` 6.48.0, apps/shipwright only). No key = log-only mode in development (counts only); in production no key = nothing is sent.
- **Owners only**, and a **one-click unsubscribe**: a signed link (HMAC, `DIGEST_SECRET`, no expiry) to a page that asks first (mail scanners open links),
  plus `List-Unsubscribe` / `List-Unsubscribe-Post` for the mail app's own button. No secret = no email at all.
- **The email is a screen:** an unknown score is "Not checked yet" (never 0), an org with no apps gets no email, a failed report says so and the other apps still show.
  Every value is HTML-escaped (titles come from customer repos); no images, no tracking pixel.

## Alternatives we turned down

- **Read as the owner (mint a session per owner):** fake sign-ins on a server are harder to reason about than one explicit org check.
- **A SECURITY DEFINER report function for the server:** a second copy of `app_report` to keep in sync with the first.
- **One function call for all orgs:** one failure would stop every org's email; a retry would resend to orgs already done.
- **Only Inngest's dedupe:** it forgets after 24 h. The claim row remembers the week for good.
- **React Email:** a new dependency for one plain email.

## Consequences

- **New tables:** `digest_sends` and `digest_opt_outs` (server only, RLS on, no browser grants), 21 pgTAP tests.
- **Production needs** `RESEND_API_KEY`, a verified sender domain in `DIGEST_FROM`, and `DIGEST_SECRET`.
- **The week is UTC.** Per-org time zones would need a time-zone column and an hourly cron.
- **A settings switch** to turn the digest back on is not built yet: today a person who unsubscribed is turned back on by deleting their row.
