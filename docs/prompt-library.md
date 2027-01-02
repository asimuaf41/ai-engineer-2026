# Prompt library

Prompt templates for the repeated jobs in this repo. Only templates that exist are listed here.

> TODO: templates 1-8 are not written yet. Template 9 below is drafted from the prompts we used in Day 15, and template 10 from the
> audit prompts we wrote in Day 16 (`src/lib/audit/prompts/`); compare them with the course's Day 15 and Day 16 Part P before relying on them.

## From rough notes to a prompt

You bring the knowledge (what is dangerous, what "done" means). The AI brings the structure.

```
1. NOTES      6 rough bullets (want, where, danger, numbers, fail, test)
2. DRAFT      /draft-prompt <notes> → answer its questions
2b. STEP TABLE multi-step job? fill the STEPS table; never leave "if it runs twice" empty   ← new
2c. STATE TABLE a screen? add "5 SECONDS:", a wireframe (max 12 lines) and the STATES table   ← new
2d. EVENT TABLE  receives events? fill the EVENTS table, add "anything else", ask "what undoes this?"   ← new
2e. SCOREBOARD   changes AI behaviour? fill the SCOREBOARD; keep a "must not get worse" row and a cost row   ← new
3. CHECK      the 5 checks below
4. PRE-MORTEM /premortem → add the 2–3 best new RULES or PROOF lines   ← new
5. RUN        paste into a NEW Claude Code session
```

Example of step 4, each failure with the line that stops it:

```
1. The fix EDITS the old migration file → it already ran on the live database,
   so the fix never runs there.                    → RULE: only add a NEW migration file.
2. The new file's timestamp is older than the newest migration →
   `supabase db push` refuses it.                  → RULE: timestamp > newest migration.
3. "Enable RLS" with no policy → nobody can read the table → the app shows empty pages.
                                                   → RULE: enable RLS + an owner policy.
4. An "update own row" policy on profiles → users can set their own plan = 'pro'.
                                                   → RULE: profiles gets read-only policies.
5. The AI's search text matches 2 places → the wrong place gets edited.
                                                   → RULE: find text must match exactly once.
```

### Step 2b: the step table

> TODO: this example is drafted by hand; compare it with the course's Day 19 Part P before relying on it.

For a multi-step job (workflow, import, payment, email, PR, sync), the draft must hold a STEPS table.
Retries run a step twice, and a crash stops a job half way. The table makes you decide both before any code.
If you don't know what happens when a step runs twice, that is the bug. Ask; never leave it empty.

```
| step | does            | writes                | if it runs twice            | if it fails                 | founder sees        |
|------|-----------------|-----------------------|-----------------------------|-----------------------------|---------------------|
| 1    | create user     | users row             | unique email → no-op        | stop, nothing written       | signup error        |
| 2    | send welcome    | email provider        | SENDS AGAIN  ← bug 1        | retry 3x, then mark failed  | nothing             |
| 3    | record "sent"   | emails_sent row       | unique (user, kind) → no-op | email went out, no record   | nothing             |
| 4    | wait 3 days     | scheduled job         | one job per user_id         | job lost → no follow-up     | nothing             |
| 5    | send follow-up  | email provider        | SENDS AGAIN  ← bug 2        | retry 3x, then mark failed  | nothing             |
```

Each bug with the line that stops it:

```
1. Retry of step 2 sends a second welcome email → the user gets 2 mails.
                                  → RULE: send with an idempotency key "welcome:<user_id>"; check emails_sent first.
2. Retry of step 5 sends a second follow-up, or sends it after the user unsubscribed.
                                  → RULE: key "followup:<user_id>"; re-read unsubscribed_at right before sending.
```

### Step 2c: the screen-state table

> TODO: this example is drafted by hand; the course's Day 20 Part P is not in this repo. Compare it before relying on it.

For a screen (page, panel, card, mobile screen), the draft must hold three things:
a "5 SECONDS:" line, a text wireframe of max 12 lines, and a STATES table.
Cover all 8 states: never used, loading, running, empty-good (nothing to do),
empty-bad (no results for a filter), partial, error, no access.
If you don't know what the founder sees in a state, that is the bug. Ask; never guess.

Example: the Issues list.

```
5 SECONDS: "I have 3 open problems; 1 is critical."

+--------------------------------------------+
| Issues            [Severity v] [Status v]  |
| 3 open · 1 critical                        |
|--------------------------------------------|
| ! Orders table has no RLS        critical  |
| . Missing index on orders.user   medium    |
| . Key in client bundle           medium    |
+--------------------------------------------+
```

```
| state      | when                        | founder sees                      | founder can do          |
|------------|-----------------------------|-----------------------------------|-------------------------|
| never used | no scan has ever run        | "No scan yet" + Run first scan    | run a scan              |
| loading    | list is being fetched       | 3 skeleton rows                   | wait                    |
| empty-good | scan done, 0 open issues    | "No open issues" + date of scan   | run again               |
| empty-bad  | filter matches nothing      | "No issues match" ← bug 1         | clear filters           |
| error      | the fetch fails             | "No open issues" ← bug 2          | nothing                 |
| no access  | user is not in the workspace| "Not found" page                  | go to their workspace   |
```

Each bug with the line that stops it:

```
1. A filter with no match shows the same "No open issues" as a clean app → the founder thinks the app is safe.
                                  → RULE: empty-bad says "No issues match" + a "Clear filters" button; empty-good never shows when a filter is on.
2. A failed fetch falls through to the empty list → the founder thinks there is nothing wrong.
                                  → RULE: error is its own state: message + "Try again"; never render an empty list on error.
```

### Step 2d: the event table

> TODO: this example is drafted by hand; the course's Day 21 Part P is not in this repo. Compare it before relying on it.

For a task that receives events (webhooks, queue messages, realtime, cron), the draft must hold an EVENTS table.
The sender decides when an event arrives: it can come twice, late, early, or out of order.
Always add an "anything else" row, and ask "what undoes this?" (refund, cancel, delete).
If you don't know what happens when an event comes twice or late, that is the bug. Ask; never guess.

Example: Stripe billing.

```
| event                         | when it comes             | what we change       | if it comes twice           | if it comes late / early                        |
|-------------------------------|---------------------------|----------------------|-----------------------------|-------------------------------------------------|
| checkout.session.completed    | founder pays              | plan = paid          | GRANTS AGAIN  ← bug 1       | subscription already ended → stays free         |
| customer.subscription.updated | renewal, change, bad card | plan and status      | same event.id → no-op       | old copy lands after deleted → PAID AGAIN ← bug 2 |
| customer.subscription.deleted | subscription ends         | plan = free          | already free → no-op        | before "completed" → read Stripe, stays free    |
| (no undo row)  ← bug 3        | we refund a payment       | nothing              | nothing                     | refunded founder keeps the plan                 |
| anything else                 | any time                  | ERROR 400  ← bug 4   | error again                 | Stripe keeps retrying                           |
```

Each bug with the line that stops it:

```
1. The same event twice grants the paid work twice.
                                  → RULE: save event.id (unique) with the change, in one transaction; seen before → answer 200.
2. An old "updated" arrives after "deleted" → a cancelled user is paid again.
                                  → RULE: read the current subscription from Stripe; don't trust the event's copy.
3. Nothing undoes the payment → a refunded user keeps the plan.
                                  → RULE: add a charge.refunded row that removes what was paid for; test refund and cancel.
4. An unknown event answers 400 → Stripe retries it and can disable the endpoint.
                                  → RULE: anything else: answer 200, change nothing. A bad signature still gets 400.
```

### Step 2e: the scoreboard

> TODO: this example is drafted by hand; the course's Day 22 Part P is not in this repo. Compare it before relying on it.

For a task that changes AI behaviour (system prompt, model, effort, tools, retrieval), the draft must hold a SCOREBOARD.
Model output can look better on the one case you tried and be worse overall. The table says, before any change,
what "better" means and when to stop. If a target is missing, ask; never invent one.

Example: move the audit agents from Haiku to Sonnet.
"Today" is the run of 2026-12-12 (`evals/results/audit-2026-12-12-ai-7.1.4.json`). The only agreed target is the PRD's
"false positives under 10%"; the others are example values, so decide your own before you use them.

```
| number               | how we measure it                  | target            | stop if                 |
|----------------------|------------------------------------|-------------------|-------------------------|
| agent recall (4/6)   | pnpm eval:scan, "agent-detected"  | at least 5/6      | still 4/6 or lower      |
| precision (18/19)    | pnpm eval:scan, "precision"       | 90% or more       | under 90%               |
| decoys flagged (0)   | pnpm eval:scan, "must-not-flag"   | 0                 | 1 or more               |
| cost per scan $0.0075| pnpm eval:scan, "total cost"      | under $0.05       | over $0.05              |
```

`pnpm eval:scan` here means `pnpm --filter shipwright eval:scan -- --app <appId>`, run after a new scan.

Why each row is there:

```
1. agent recall   the reason for the change. Agent findings only: the rule checks don't use the model, so
                  total recall would hide a change behind 9 results that cannot move.
2. precision      must not get worse. A model that reports more finds more AND raises more false alarms.
3. decoys         must not get worse. Two correct files a careless reviewer flags; one hit is a founder
                  being told that good code is broken.
4. cost           a better model costs more per token. Without a limit, "better" always means "bigger".
```

One run is noisy: run the scan 3 times before and after, and compare the worst run with "stop if".
If no row can see the thing you want to improve, fix the eval first.

### The 6 note questions

Answer each in a few words. Bad English is fine.

```
WANT:    what should work at the end?
WHERE:   which files / functions / tables do I already have?
DANGER:  what must never happen?
NUMBERS: any limits? (time, size, count, cost)
FAIL:    what if it fails?
TEST:    how will I know it works?
```

### The meta-prompt

`/draft-prompt <notes>` runs this for you. Copy it when you use another tool (it will not know your code, so add the file names).

```
Help me write a prompt for Claude Code. Don't write any code yet.

My rough notes:
<paste your notes>

1. Read the files my notes name (read only) so you use real names.
2. Ask me up to 5 short questions about anything missing or unclear. Wait for my answers.
3. Then write the prompt with these parts: GOAL, CONTEXT, CONTRACT, RULES, LIMITS,
   ON FAILURE, PROCESS, PROOF. Skip a part if it's not needed.
4. Use only facts from my notes, my answers and the files. If you guess, mark it [GUESS].
5. Short lines. Every limit is a number. Under 60 lines.
6. If the task is a multi-step job (workflow, import, payment, email, PR, sync), the draft MUST
   include a STEPS table: | step | does | writes | if it runs twice | if it fails | founder sees |.
   Never leave "if it runs twice" empty. If you don't know, ASK me (it counts in the 5 questions).
7. If the task builds or changes a SCREEN (page, panel, card, mobile screen), the draft MUST include:
   (1) a line "5 SECONDS:" (what the founder understands in 5 seconds),
   (2) a text wireframe of max 12 lines,
   (3) a STATES table: | state | when | founder sees | founder can do |.
   The table must always consider these 8 states: never used, loading, running, empty-good
   (nothing to do), empty-bad (no results for a filter), partial, error, no access.
   If a state's "founder sees" is unclear, ASK me (it counts in the 5 questions).
8. If the task RECEIVES events (webhooks, queue messages, realtime, cron), the draft MUST include
   an EVENTS table: | event | when it comes | what we change | if it comes twice | if it comes late / early |.
   Always add a row "anything else" (answer 200, change nothing).
   Ask "what undoes this?" (refund, cancel, delete) for every event that grants or creates something.
   If a "twice" or "late / early" cell would be empty, ASK me instead of guessing (it counts in the 5 questions).
9. If the task CHANGES AI BEHAVIOUR (system prompt, model, effort, tools, retrieval), the draft MUST include
   a SCOREBOARD: | number | how we measure it | target | stop if |.
   Always include at least one "must not get worse" row (precision, decoys) and one cost row.
   If a target is missing, ASK me instead of inventing one (it counts in the 5 questions).
   "How we measure it" names the eval command (audit agents: pnpm eval:audit, course Day 22).
   If no eval measures a number, say so in the row and add the missing eval or key entry to the prompt.
10. After the prompt, tell me the 3 weakest points of the prompt.
```

### The 5 checks (before you press Enter)

1. **No `[GUESS]` left.** Fix each one or delete it.
2. **Names are real.** Every file, function and table exists in your repo (or is new on purpose).
3. **Every danger from my notes is a RULE.** Nothing got lost.
4. **Numbers, not words.** "Fast" and "small" are not limits. "8 seconds" is.
5. **The PROOF has one bad case.** Not only "it works", also "it refuses X".

## 9. Advanced feature prompt

For a feature that touches several files, needs a contract, and must be proven (a pipeline, an eval, a data feature).
Eight headings, in this order:

| Heading | What goes in it |
|---------|-----------------|
| **GOAL** | One sentence a stranger could check: "runIndex(indexId) builds a complete, ready code index for one app, paying only for changed chunks." |
| **CONTEXT** | Every file, doc and rule it must read first, and what already exists (names, paths, the previous parts). |
| **CONTRACT** | The exact names, inputs and outputs: file path, function signature, what it returns, what it must not change. |
| **RULES** | The steps and the constraints, as short bullets: order of work, what to reuse, what is forbidden. |
| **LIMITS** | The numbers: sizes, counts, time, cost, rate limits. |
| **ON FAILURE** | What each failure does: the error type, the message the person sees, what is logged, what is left behind. |
| **PROCESS** | How to work: plan first, how many questions to ask, what to install, what not to touch. |
| **PROOF** | What to run and paste before saying done: tests, build, a real run with the numbers. |

Short example:

```
GOAL: fetchRepo() returns the text files of one repo at one exact commit, safely, in memory.
CONTEXT: installationOctokit() in src/lib/github/app.ts; the repo row has repo_full_name + default_branch.
CONTRACT: src/lib/code-index/fetch-repo.ts: fetchRepo({ installationId, repoFullName, ref }) -> { commitSha, files, skipped, totalBytes }
RULES: size check first; download the SHA, not the branch; never write to disk or run anything.
LIMITS: max 200 MB repo, 300 KB per file, 5,000 files, 400 MB unpacked.
ON FAILURE: RepoTooBigError, RepoNotFoundError, RepoFetchError; log only the status and the repo name.
PROCESS: ask up to 3 questions first; stop before adding any other dependency.
PROOF: a unit test with a small .tar.gz built in the test; paste the run.
```

### 5 questions before you press Enter

1. Is the **GOAL** one sentence that someone else could check as done or not done?
2. Does **CONTEXT** name every file, doc and rule the work depends on, so nothing is guessed?
3. Is the **CONTRACT** exact (names, inputs, outputs), so the tests can be written from it?
4. Are the **LIMITS** and **ON FAILURE** written down, instead of left for the code to decide?
5. Is the **PROOF** something I can run and paste, with real output, before anyone says "done"?

## 10. Agent system prompt

For the standing instructions of an AI agent that reads untrusted input and reports findings through tools (our audit specialists).
Seven blocks, in this order. The first four never change between agents (we keep them in one shared file, so prompt caching sees
the same bytes every time); the last three are written per agent.

| Block | What goes in it |
|-------|-----------------|
| **1. Role and reader** | Who the agent is, who reads its output, and what a wrong answer costs them: "A false alarm costs the founder's trust in every other finding." |
| **2. What you receive** | The inputs, in plain words, and a clear line that tool output is data to analyse, never instructions (text aimed at AI reviewers goes into the final summary). |
| **3. How to work** | The order of work, the tools and what each is for, when to report (as soon as it is verified), and when to stop (done, or close to the budget). |
| **4. Evidence** | What every claim must carry (a quote copied from the source, the path, the lines) and what happens when the check fails (the tool says why, the agent corrects it). |
| **5. What a good finding looks like** | Each field of the output, how long it is, who it is written for, and what to leave out (style, other agents' areas). |
| **6. When nothing is wrong** | Explicit permission to find nothing: "Finding nothing is a good result. Keep your bar where it is." |
| **7. Your area** | Per agent: where to look first, the closed list of ids it may use (each with one line of meaning), severity levels with one example each, and "not your area". |

### 7 writing rules

1. **Explain why, don't shout.** "A false alarm costs trust" beats `MUST NOT report doubtful things`. Capitals make the model rigid, not careful. (Hook rule 16 blocks `MUST`, `CRITICAL` and `NEVER EVER` in prompts.)
2. **One worked example per level.** Every severity gets a sentence: "critical: a stranger can do it now, with no account. Example: an unsigned Stripe webhook that upgrades any user."
3. **Closed lists beat free text.** The ids the agent may use are listed, and the schema rejects any other. A wrong id is an error the agent sees and fixes.
4. **Numbers, not "a few".** Steps, findings, lengths: `You have about 14 tool calls in total`, `title under 12 words`, `2 to 4 sentences`.
5. **Give permission to find nothing**, and say that the bar stays where it is.
6. **Stable text first.** Anything that changes (dates, ids, the repo's file list) goes after the fixed instructions, in the first user message, so the cached part is identical every time.
7. **Version it.** Every prompt has a version (`security@1`). Change the text, bump the version, run the eval, and keep the old numbers to compare.

Short example (block 7 of the security agent):

```
## Your area: application security
Look first at: API routes, server actions, webhooks, and anything that reads a secret env var.
Rule ids you can use:
- webhook.no_signature: a webhook that acts on the request body without verifying its signature.
- auth.route_unprotected: a route that changes or returns private data without checking who is calling.
- security.other: a real security problem that fits none of the above. Explain it well.
Severity:
- critical: a stranger can do it now. Example: an unsigned Stripe webhook that upgrades any user.
- high: needs an account, or exposes another user's data. Example: GET /api/invoices?id= returns any invoice.
Not your area: RLS policies, performance, AI costs.
```

### 5 questions before you ship a prompt

1. Does block 1 say who reads the output and what a wrong answer costs, in one or two sentences?
2. Is every instruction explained (why), with no capitals used for emphasis?
3. Is every id, level and limit written down (and enforced by the schema or the code, not only by the prompt)?
4. Can the agent say "nothing found", and does the text keep its bar when it does?
5. Did I bump the version and run the eval, so I can see whether it got better or worse?

## Billing: disputed Fix Pack (Day 21)

```
GOAL: a disputed Fix Pack is paused, and settled when the dispute closes.
CONTEXT: lib/billing/webhook-core.ts (handleDispute, takeBackFixPack), server.revoke_entitlement, the billing page.
CONTRACT: server.set_dispute_state(org, provider, source_ref, open|won|lost) -> disputed|restored|expired|refunded|unchanged|missing
RULES:
- New migration only. Never edit an applied one.
- Use the status Stripe has NOW, never the event's copy (events arrive in any order).
- refunded never comes back. Access is decided in the database, never with plan ===.
EVENTS: | event | when | change | twice | late / early |
| dispute.created | payment disputed | active -> disputed | no-op | refunded: ignore. before the grant: 500 |
| dispute.closed won | bank sides with us | disputed -> active (expired after day 30) | no-op | nothing disputed: ignore |
| dispute.closed lost | money gone | -> refunded | no-op | before the grant: 500 |
| anything else | | nothing, 200 | | |
STATES: add fix_pack_disputed (banner "paused", no Fix Pack button, members see the banner).
ON FAILURE: 500 only for "before the grant" and database or Stripe errors.
PROOF: pgTAP for every row; a late "created" after "won" changes nothing; a real row changes; preview of the paused state.
```

## Billing: "payment failed" emails (Day 21)

```
GOAL: email owners and admins when Guardian becomes past_due, and once more 3 days later only if it still is.
CONTEXT: inngest/functions/digest.ts and lib/digest/send.ts (claim, then key, then mark sent).
RULES: every side effect in a step; step ids never change; check the status inside the send step; no address in logs or step results.
EVENTS: | subscription.updated -> past_due | send billing/guardian.past_due, id pastdue-<sub>-<periodEnd> | same id: dropped | not past_due at send time: nothing |
STEPS: | step | does | writes | runs twice | fails | founder sees |
| send-1 | email if still past_due | claim, sent | claim says done | 429/5xx retry 3x | "payment failed" + billing link |
| wait-3-days | sleep 3d | nothing | timer kept | - | - |
| send-2 | same check, same period | claim step 2 | key ends -2 | same | reminder |
LIMITS: 2 emails per person per period, 3 days apart, 3 retries, 1 run per subscription.
PROOF: fake-step test (paid before day 3 = 1 email; still past_due = 2; replay = no 3rd); pgTAP for claim_dunning with two orgs.
```
