# 0018 — Durable audits: an Inngest workflow, the database as the source of truth

Date: 2026-12-12 · Status: Accepted

Why Inngest, and what we turned down: see ADR 0019.

## Context

Until Day 18 an audit ran inside `after()` on the audit page (limit 300 seconds). That has three problems:

- **A crash, a deploy or a timeout ends it half way.** The scan stays "running" until a clean-up marks it failed 30 minutes later.
- **A retry would pay twice and hide it.** `agent_runs` cost was set, not added, so a re-run agent looked cheaper than it was.
- **The founder sees nothing between "started" and "done".**

## Decision

- **The audit is an Inngest function (`run-audit`) with one step per piece of work:** claim, rules, five agents at the same time, live
  proof, finish. Each finished step is saved by Inngest, so a crash resumes from the last finished step. The click only queues the
  scan (`queue_scan`) and sends an `audit/requested` event with the id `audit-<scanId>`, so a second send does nothing.
- **The database stays the source of truth.** `run_steps` has one row per step (queued, running, retrying, done, failed, skipped,
  canceled) and the page reads it. Realtime is a nudge ("something changed"), never data, so a missed message costs nothing.
- **Steps return small facts only** (`{ ok, count, costUsd }`). Findings, file contents and prompts are never returned, because
  returned values are stored and replayed.
- **Cost is added per attempt** (`record_agent_attempt`), and the $2.50 budget is read from the database (`scan_cost`) before each
  agent, so retries are counted. The agents' own status updates never touch cost.
- **One run owns a scan.** `claim_scan` refuses a second run id (SQLSTATE `SWD01`): the duplicate ends quietly, with no retry.
  A canceled or failed scan answers `stop` to the next step, and the workflow ends.
- **Failure policy per step.** An agent that fails its first try is retried once; if the second try fails too it is marked failed
  and the audit goes on (no throw). Live proof works the same way and can never fail the audit. `onFailure` closes the scan with a plain
  message, and a cron sweeper (`sweep_stuck_runs`) catches runs that lost their workflow.
- **Five agents, not four:** the step list is built from `AREAS`, and `queue_scan` is always given all of them.
- **Local development:** `INNGEST_DEV=1` (set by hand in the local env file, never in Vercel) plus `pnpm dev:inngest`. No `isDev` in code.

## Consequences

- The 300-second page limit no longer limits the audit. `/api/inngest` has its own limit and a 240-second checkpoint.
- Every agent step reads the code index again (about the same work as before, five times). A shared cache is a later optimisation.
- `runAudit` / `runAuditCore` stay for scripts (`try-audit`) and tests; the workflow uses the same helpers, split by step.
- Fixes (Day 18) are not durable yet: they still use `after()`. That is Part E.

## Live progress and Stop (Day 19, part 3)

- **The database is the truth, realtime is a nudge.** The audit page draws `run_steps` and the scan from the server on the first paint. The browser
  listens on the channel `run:scan:<id>` (topic `changed`); on ANY message it reads `run_steps` and the scan again with the browser Supabase client (RLS).
  The message content is never shown, so a missed or fake message can't make the page wrong.
- **Realtime down = polling.** If the connection is not open, the card asks the database every 5 s, stops when the run is over, after 15 minutes, or on unmount.
  When the run ends the page is refreshed once so the server draws the results. Day 16's `router.refresh()` every 3 s is gone from the audit page
  (the Code and Fix pages still use `AutoRefresh`).
- **One token minter:** `src/lib/realtime/token.ts` (`getRunToken`). It checks the person is a member and the scan belongs to that workspace (else 404).
- **Stop = database first.** `stopAudit` calls `cancel_scan` (any member), then sends `audit/cancel.requested` (id `cancel-<scanId>`). If the send fails we only log:
  the scan is already canceled, so the next step hears "stop". A second click or tab gets "Already stopped".

## Follow-up: one live budget, five agents, a clock the page and the database share

- **Shared budget, counted live.** The five reviews run together, and each used to read the audit's spend only when it started (about $0 for all),
  so the real worst case was about $3.00 against $2.50. Now every model step's cost is added to `agent_runs.cost_usd` as the step ends
  (`server.add_agent_cost`, which returns the whole scan's total). Each agent stops when that total passes $2.50. Overshoot is at most one step per running agent.
  Writes go one at a time (`createBudgetGuard`). A failed write fails closed: the agent stops, and the money that could not be written is added afterwards.
  A crash loses nothing that was already written, so a retry can't hide what the first try cost.
- **Five at once is allowed** (the old "at most 4" came from the single-process runner). A busy provider is handled gently: the agent step waits (at most 60 s)
  and tries once more, and the card says "Busy right now. Trying again in N s".
- **Retry decisions come from the database** (`run_steps.attempt`, +1 each time a step starts), not from the engine's counter. Two tries per step, then "Couldn't check this time".
- **Lost = no sign of life for 20 minutes**, on the page and in the database (`isStopped` / `canRunAgain`). Day 16's "6 minutes since it was created" would have hidden a healthy durable audit.
- **Sweeper:** `sweep-stuck-runs` runs every 10 minutes and calls `server.sweep_stuck_runs()`.
  Known edge: a scan waiting more than 10 minutes behind the workspace's 2-run limit has no run id yet and would be failed as "never started".
- Production needs `INNGEST_EVENT_KEY` and `INNGEST_SIGNING_KEY` (declared in the app's env schema, set in Vercel).

## Part 4: fixes and pull requests are durable too

Before: a template fix was made inside the click, an AI fix with `after()` (up to 150 s), and the pull request inside the "Approve" click. A crash,
a deploy or a GitHub hiccup left a fix "generating" or "approved" with nobody working on it. Now two workflows (`src/inngest/functions/fix.ts`):

- **`make-fix`** (event `fix/requested`, id `fix-<fixId>`). `prepareFix` (the quick checks, the 5-per-hour AI limit, the row) runs in the action; `runFix`
  makes the patch in ONE durable step with three display-only progress lines (read, write, check). A fix that is no longer "generating" is left alone,
  so running twice is safe. A free template that hits an unexpected error is tried once more; an AI fix is never retried (it costs money): it fails
  with a plain sentence and what it cost. Every AI attempt, also a failed one, adds a `usage_events` row.
- **`open-pr`** (event `fix/approved`, id `fix-approved-<fixId>`). `stale_check` (read only) then `open_pr` (the only step that writes to GitHub).
  `openPrWith` asks GitHub "does the branch or PR exist?" before every write and checks staleness again right before writing, so a retry never makes a
  second PR and a stale fix never makes one. One job per repo at a time (`concurrency` key = app id).
- **GitHub errors decide the retry** (`github/classify.ts`): 401/404 give up ("Shipwright lost access to this repo. Reconnect GitHub."); 403/429 with
  `retry-after` wait that long (at most 120 s); 5xx, timeouts and unknown errors retry (4 times). A missing permission is not an error: the step
  fails with a plain sentence and the fix stays approved, so the person can allow it and press "Open pull request". `openPrWith(..., { rethrow: true })` is
  the workflow's mode; the button keeps getting sentences.
- **Never "approved" for ever:** `onFailure` fails the fix if it is still approved; the sweeper (every 10 minutes) fails an approved fix after 60 minutes.
- **If the send fails after approving:** the approval is saved, the page says "Approved. Starting the PR failed." and a **Retry** button sends the SAME event
  id (Inngest drops duplicates for 24 hours), so the job can never start twice.
- **One card for both:** `<RunProgress kind="fix"/>` shows the make-fix steps while "generating" and the pull-request steps while the job runs; Day 18's
  `AutoRefresh` on the review page is gone. `eval-fix` and `try-fix` still call `makeFix` (= `prepareFix` + `runFix`) directly: no workflow, no PR.
