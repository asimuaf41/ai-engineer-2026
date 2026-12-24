---
paths: ["packages/ai/src/shared/report*", "apps/shipwright/src/lib/report/**", "apps/shipwright/src/app/api/v1/**", "apps/shipwright/src/components/report/**", "apps/mobile/src/**/report*"]
---

# report rules (the founder report: one SQL read, one contract, two doors)

Why: the web page and the phone must show the same numbers, and a phone build lives for months. See ADR 0020. Hook rule 20 enforces points 9, 10 and 11.

## Remember (Day 20)

1. **Notes → draft → 5-second line → wireframe → state table → pre-mortem → run.**
2. **List every state** before the code exists: never used, running, empty-good, empty-bad, error, no access.
3. **Unknown is not zero.** A missing number gets words, not a `0`.
4. **Contracts are written by you,** field by field. The AI may write the code, not the names.
5. **One function, two doors.** Server components call it, apps call the route.
6. **Animate change, not arrival.** Every motion needs a *when*, not only a *how*.
7. **Missing and not-yours look the same** (404).
8. **No fake data to fill a gap.** Say what to show instead.

## Our rules

9. **Read as the calling user.** No admin client in `lib/report` or `app/api/v1`. RLS is the guard, so a bug in our code still can't leak another org's data.
10. **Server components call `getReport()` directly.** Never fetch our own `/api/v1` from a `page.tsx` or `layout.tsx` (an extra hop, and the cookies are lost).
11. **The score comes from the report** (`scans.score`). No `productionScore(` in `components/report` or the phone app.
12. **v1 only grows.** Add optional fields. Rename or remove a field = v2, and v1 keeps running until old app builds are gone.
13. **The contract lives in `packages/ai/src/shared/report.ts` and nowhere else.** Web and phone import it; neither keeps its own copy.
14. **Errors are `{ error: code }`** with a plain code (`sign_in_required`, `bad_app_id`, `not_found`, `rate_limited`, `report_unavailable`). Never HTML, never a raw message.
15. **404 for missing and not-yours.** A 403 would tell a stranger the id is real.
16. **ETag + 304.** The ETag is a hash of a body with no changing timestamps; `If-None-Match` that matches gets a 304 with no body.
17. **Dates are ISO strings** in the contract. No `Date`, no React node, nothing that isn't JSON.
18. **The weekly digest is the only server reader of reports** (`lib/digest/send.ts`, ADR 0021). It uses the admin client because a cron has no user,
    so it checks the org first: only apps with `org_id` = this org, only that org's owners. Nowhere else reads a report as the server.
19. **A phone that can't parse the answer shows "Please update Shipwright",** never a crash. No token, key or secret in the app.
