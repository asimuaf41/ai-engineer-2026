# 0016 — Live proof: read-only checks against the running app

Date: 2026-12-05 · Status: Accepted

## Context

Day 16 findings quote the code (ADR 0015). A quote proves the code is real, not that the problem is real:

- **The live database can differ from the repo.** Founders create tables and change rules by clicking in the Supabase dashboard.
- **A founder acts on what we can show.** "A stranger can count 3 rows of `profiles`" is understood; a line of SQL often is not.
- **We are now touching a production system that is not ours.** A check that writes, reads data, costs money or can be pointed at a
  stranger's site is worse than no check.

## Decision

- **Read-only live checks, three kinds.** SQL on Postgres's catalog only (hosted: the read-only SQL endpoint with the founder's
  connected access; sandbox: a read-only transaction), stranger counts with `HEAD` and the public key (a number, never a row), and a
  scan of the JavaScript the website sends to every visitor, looking for Supabase secret and service keys.
- **Verified sites only.** The website is loaded only after the founder put our verification file on it. Requests refuse private
  addresses. Before database checks we confirm the Supabase project belongs to the connected organization.
- **Proof badges.** Every finding says how sure we are: "Proven live", "Not reproduced", "Couldn't check" or "Code evidence only".
  Proof changes the status (`open` or `proven`), never the severity or the score.
- **Live-only findings.** A table that is open in the live database and named by no code finding becomes its own finding ("Found in
  your live database"), with no file.
- **Inside every audit,** after the findings are saved and before the scan is closed, only when the founder switched it on. At most
  60 s (the AI checks stop at 220 s to leave room). It can never fail an audit. Admins can re-check one finding, once a minute.
- **Smoke tests in CI.** Every pull request type-checks, builds and runs a few signed-out browser tests, including our own bundle
  scanner on our own pages.
- **Limits and safety rules** are in `.claude/rules/live-checks.md`; hook rule 17 blocks writes, other `POST`s and reading rows in
  `src/lib/live`.

## Alternatives rejected

- **Reading sample rows:** a stronger demo, but we would be holding the founder's users' personal data.
- **Proving by writing (a fake webhook, a test row):** changes production, can charge money or send email, and cannot always be undone.
- **Scanning any URL a user types:** our server would become a tool to probe other people's sites and internal addresses.
- **A headless browser on Vercel for every audit:** heavy and slow for the page limit; a Day 19 worker can do it if we need it.
- **The hosted SQL endpoint with a write scope:** one bug could then change a founder's database; the read-only endpoint cannot.

## Consequences

- Day 18 fix PRs start from proven findings first: they are the ones a founder can be sure about.
- Day 19 moves the live step into the durable workflow, which removes the squeeze between the AI checks and the page limit.
- A very slow audit may cut off its last AI agent at 220 s.
- A "Not reproduced" website result only covers what the home page loads, so a clean scan never takes back an earlier proof.
- Hosted database checks and verification of a real public site have not been run yet: only the local sandbox.

### Eval (Part H)

TODO: the audit eval does not report proof yet (Day 17, Prompt 6). Fill this in after running it on Vibe Notes.

| Measure | Value |
|---|---|
| proven (expected "live" items that were proven, of 7) | TODO |
| false proofs (must be 0) | TODO |
| "code evidence only" items that got proven | TODO |
| live status | TODO |
| live step time | TODO |
| scan id, date | TODO |
