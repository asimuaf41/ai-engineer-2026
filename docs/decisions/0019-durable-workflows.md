# 0019 — Durable workflows: Inngest inside the Next.js app

Date: 2026-12-14 · Status: Accepted

ADR 0018 describes how the audit and the fix jobs work. This one records why we chose Inngest, what we turned down, and what it costs.

## Context

Audits, fixes and pull requests take from a few seconds to a few minutes, cost money (AI) and write to a founder's GitHub. Run inside a click or
`after()`, a crash, a deploy or a timeout ends them half way, a retry can pay twice or make two pull requests, and the founder sees nothing in between.

## Decision

- **Inngest v4, running inside the Next.js app** (`/api/inngest`). Jobs are functions made of steps; each finished step is saved, so a crash resumes from the last one.
- **The database is the source of truth.** `run_steps` has one row per step, and the page reads it. Realtime messages are a nudge ("something changed"), never data,
  and a 5-second poll is the backup, so a missed message costs nothing.
- **Stuck detection by heartbeat.** Every step refreshes a heartbeat; a run quiet for 20 minutes is lost, and a sweeper (every 10 minutes) closes it.
- **Cost is added per attempt**, never replaced, and the $2.50 audit budget is read from the database, so retries are counted.
- **Events carry ids only, with fixed event ids** (`audit-<id>`, `fix-<id>`, `fix-approved-<id>`): a second click or a Retry is the same event, and Inngest drops duplicates for 24 hours.

## Alternatives we turned down

- **`after()` plus `maxDuration`:** the page limit (300 s) is the job limit, and a crash loses the job with no record. This is what we had.
- **Trigger.dev:** a second deployment to run and watch, and no step longer than 5 minutes for us yet.
- **Vercel Workflow:** ties our jobs to Vercel. We revisit it if we commit to Vercel for good.
- **Supabase Queues:** we would build the workers, the retries and a run viewer ourselves.
- **Page state from realtime messages:** a missed or fake message would make the page wrong. The database stays the truth.

## Consequences

- **Inngest limits and price.** The Free plan allows 5 concurrent steps and 50,000 executions a month. A paid plan (Pro, $99 a month) goes into the Day 21 pricing math.
- **Push audits (Day 25) reuse `audit/requested`** with a `trigger: 'push'` field, so one workflow serves both buttons and pushes.
- **Two things to run locally:** `pnpm dev` and `pnpm --filter shipwright dev:inngest`, plus `INNGEST_DEV=1` in `.env.local`. Production needs `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY`.
- **Guard rails:** hook rule 19 blocks `isDev` in workflow code, `after()` in audit and fix code, a second realtime token minter, and `step.realtime.publish`. The rules are in `.claude/rules/workflows.md`.
- **Step ids and returned values are a contract.** Steps return ids and counts only, and an id is never renamed while runs may be in flight.
