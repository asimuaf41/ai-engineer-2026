# 0020 — Founder report API: one SQL read, one contract, one function

Date: 2026-12-18 · Status: Accepted

## Context

A founder wants one number and to know if it is getting better. The web dashboard and the phone must show the same report. A web deploy reaches every
user in a minute, but a phone build stays installed for months, so whatever the phone reads must not break when we change the database.

## Decision

- **One SQL read:** `public.app_report(p_app_id)` is `security invoker`, so it runs as the caller and RLS decides. Not a member → `null`; anon → no access.
  It holds the "worst first" order and the points, next to the score weights in `finish_scan`.
- **One Zod contract:** `ReportV1` in `packages/ai/src/shared/report.ts`. The server checks its output with it, the phone checks its input with it.
- **One function:** `getReport(supabase, appId)` runs the read, renames fields in one mapper and parses. Server components call it directly;
  `/api/v1/apps/[appId]/report` calls the same function. JSON errors are `{ error: code }`, missing and not-yours are both 404, and an ETag gives a 304.
- **The first proof is kept** in `evidence.before_*` (a trigger copies it once). Day 17's Re-check overwrites the normal columns, so the "after" is the latest result
  and the "before" is never lost.
- **A public demo route** (`/api/v1/demo/report`, no database) feeds the phone until login arrives, and the public `/sample-report` page uses the same `DEMO_REPORT`.

## Alternatives we turned down

- **Mobile queries Supabase tables directly:** a schema change would break old app builds that are still on phones.
- **GraphQL:** one screen does not need a query language, a server and a schema on top of the contract.
- **Admin client + manual org checks:** one forgotten check is a data leak; with the user's client the database still refuses.
- **tRPC:** the phone and a future MCP server want plain HTTP and JSON, not a TypeScript-only client.

## Consequences

- **Numbers today:** the demo report is 2,989 bytes of JSON; a matching `If-None-Match` returns a 304 with an empty body; `/sample-report` scores 100 / 100 / 100 / 100 in Lighthouse (mobile).
- **Day 26 adds the Bearer token on mobile.** Only the URL and one header change; `getApiUser` already accepts a Bearer JWT and builds a client as that user.
- **Day 25 Guardian re-audits** show as "Re-checking" (an `activeAudit` next to the old report), not as a blank page.
- **A future MCP server (Phase 5)** can reuse `/api/v1` as plain HTTP.
- **v1 only grows.** New fields are optional; a rename or removal is v2 and v1 stays until old app builds are gone.
- **Guard rails:** hook rule 20 blocks the admin client in report code, `/api/v1` inside server pages and layouts, and `productionScore(` in report UI and the phone app
  (except the Day 11 swipe demo). The rules are in `.claude/rules/report-api.md`.
