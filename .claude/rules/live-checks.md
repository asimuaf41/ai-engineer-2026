---
paths:
  - "apps/shipwright/src/lib/live/**"
---

# live-check rules (we look at a founder's running database and website)

Why: this code touches somebody else's production system. One write, one downloaded row or one scan of a stranger's site would end
the founder's trust. See ADR 0016. Hook rule 17 enforces parts of 1, 2 and 4 (it ignores comments and test files).

## The 7 safety rules (Day 17)

1. **Read-only.** We never write to the founder's database or site. Not even "just a test row". The only `POST` is the read-only SQL
   endpoint (`.../database/query/read-only`) in `sql-hosted.ts`. The sandbox uses a read-only transaction.
2. **Count, don't read.** To prove a table is open, we ask how many rows a stranger can see and get one number back: `HEAD` with
   `Prefer: count=exact`. We never download a row.
3. **Only the public key** for stranger checks: the key every visitor already has. A secret key is refused before it is saved or sent.
4. **Only the catalog.** SQL reads Postgres's own tables (`pg_class`, `pg_policies`, …), never the founder's tables, and no `.rpc()`.
   It runs with the founder's connected Supabase access, after checking the project belongs to the connected organization.
5. **Only sites the founder owns.** A website is loaded only after the verification file was found on it (the development sandbox is
   the one exception, and it is off in production). Fetching goes through `safe-fetch.ts`: https, no private addresses.
6. **No money.** We never call a paid route (AI, email, SMS). That is the founder's bill.
7. **Small proof.** Evidence is names, numbers, yes/no and status codes. Max 8 KB. Never row values, never keys (at most the first
   12 characters of a leaked one).

## Limits

| What | Limit | Where |
|------|-------|-------|
| One request | 8 s | `REQUEST_TIMEOUT_MS` (`limits.ts`), `SCAN_LIMITS.requestMs` |
| Tables per run | 40 | `MAX_TABLES` |
| Requests to the database and Data API per run | 60 | `MAX_REQUESTS` |
| Database part | 45 s | `RUN_TIMEOUT_MS` |
| Whole live step inside an audit | 60 s | `LIVE_STEP_MS` (`lib/audit/merge.ts`) |
| Files per website scan | 60 | `SCAN_LIMITS.files` |
| Bytes per website scan | 15 MB | `SCAN_LIMITS.totalBytes` |

A limit that cuts a check short never turns into an all-clear: the answer is "inconclusive", or the run says what it did not look at.

## Before saying "done"

- `pnpm --filter shipwright test:unit` and, for a schema change, the proof in `database.md`.
- Against the local sandbox only: `pnpm --filter shipwright try:live -- --app <sandbox appId>` and `try:bundle`.
- `pnpm check-types` and the `code-reviewer` subagent on the diff.
