---
paths: ["apps/shipwright/src/inngest/**", "apps/shipwright/src/lib/runs/**", "apps/shipwright/src/lib/realtime/**"]
---

# workflow rules (Inngest: audits, fixes and pull requests that must survive a crash)

Why: a long job that dies half way leaves a founder with a scan "running" for ever, a fix nobody makes, or two pull requests. A retry can also
pay a model twice. See ADR 0018 (audits) and ADR 0019 (the decision). Hook rule 19 enforces points 10 to 13.

## Remember (Day 19)

1. **Notes → draft → step table → check → pre-mortem → run.**
2. **Every side effect inside a step.** Code outside steps runs on every replay.
3. **Fill the "runs twice" column yourself.** That's where the money bugs hide.
4. **Retry is 3 decisions:** retry, retry later (`RetryAfterError`), never retry (`NonRetriableError`).
5. **AI steps retry once, then report honestly.** Cost is added, never replaced.
6. **The database is the truth, realtime is a nudge, polling is the backup.**
7. **Stop in the database first, then tell the engine.**
8. **Step ids are forever.** Return ids and counts, not data.

## Our rules

9. **Step ids are never renamed.** A run in flight keeps its old ids; the page and `run_steps` match steps by id. A new step gets a new id.
10. **Dev mode is an env var, never code.** `INNGEST_DEV=1` in `.env.local` only; no `isDev` in `src/inngest/**` (it would turn off signature checks in production).
11. **No `after()` for an audit or a fix.** The click saves the row and sends an event with a fixed id (`audit-<id>`, `fix-<id>`, `fix-approved-<id>`); a workflow does the work.
12. **One place mints realtime tokens:** `lib/realtime/token.ts`, after the org check. Nobody else calls `getClientSubscriptionToken`.
13. **Nudges ride on an existing step:** `inngest.realtime.publish` inside a step. `step.realtime.publish` would cost one execution per nudge.
14. **Steps return ids and counts only** (`{ ok, count, costUsd }`). Returned values are stored and replayed: never code, findings, diffs or tokens.
15. **AI steps retry once** (2 tries, counted in `run_steps.attempt`). The second failure is reported in plain words and, for an agent, the audit goes on.
16. **Errors pick the retry:** `NonRetriableError` for 401, 404 and bad input; `RetryAfterError` for 429 and 403 with a `retry-after` header (at most 120 s);
    everything else (5xx, timeouts) retries. Classification lives in `lib/fix/github/classify.ts`; logs carry a status number, never a token.
17. **Concurrency:** 2 runs per workspace for audits and fixes; 1 pull-request job per app.
18. **The audit budget is $2.50 across all attempts.** Cost is added per attempt (`add_agent_cost`) and read from the database before each agent, so a retry can't hide what the first try cost.
19. **The sweeper runs every 10 minutes** (`sweep-stuck-runs`, cron `TZ=UTC */10 * * * *`). A run with no sign of life for 20 minutes is lost; an `approved` fix is failed after 60.
20. **Idempotent writes.** Every write asks "does it exist already?" first (`claim_scan`, `add_run_steps`, "branch or PR exists?"), so running a step twice changes nothing.

## Before saying "done"

- `pnpm --filter shipwright test:unit` and `SKIP_ENV_VALIDATION=1 pnpm check-types`; `pnpm db:test` for any schema change.
- The `code-reviewer` subagent on the diff.
- Real proof (needs `INNGEST_DEV=1` and `pnpm --filter shipwright dev:inngest`): the run shows in http://localhost:8288, and killing `pnpm dev` mid-run resumes without a second pull request.
