---
paths:
  - "apps/shipwright/src/lib/fix/**"
  - "apps/shipwright/src/components/fix/**"
---

# fix-PR rules (we change a founder's code, but only after a person approves it)

Why: this is the one place where Shipwright writes to a founder's GitHub. A wrong write, a merge or a push to `main` would break their
app and their trust. See ADR 0017. Hook rule 18 enforces part of 5 and the diff-as-text rule (it ignores comments and test files). It is a tripwire, not a wall: the
real guard is the narrow client type in `github/open-pr-core.ts`, which has no merge, ref-update or content-write calls.

## The fix ladder: not every problem gets an AI fix

`planFor()` in `lib/fix/plan.ts` decides. A rule that is not in the table goes to the agent.

| Plan | When | Rules today | Cost |
|------|------|-------------|------|
| Template | The fix always has the same shape; plain code fills in the names | `rls.disabled`, `rls.policy_always_true`, `rls.definer_no_search_path`, `perf.missing_fk_index` | $0 |
| Agent | The fix depends on the code around it | everything else (webhook signature, unprotected route, ...) | cents |
| Manual | A pull request can't solve it | `secrets.committed` (the keys are already in git history: rotate first) | $0 |
| Expert | It needs a decision, a new service or a new dependency | `ai.no_rate_limit`, `rls.privilege_escalation` | paid work |

A template that cannot apply safely says so, and only then is the person offered the AI (`methodFor`). The browser never picks the paid path.

## The 5 safety ideas (Day 18)

1. **Edits, not files.** The AI sends small edits: "find this exact text, replace it with this". The find text must match **exactly once**
   (`lib/fix/apply.ts`). Not unified diffs (models are bad at line numbers), not whole files (they silently drop lines).
2. **A guard checks every edit,** from a template or from the AI (`lib/fix/guard.ts`). A refusal stops the fix; a flag is shown to the founder.
3. **Checks without running code.** We never run a founder's code (rule 15). In memory we check: the edits apply cleanly, the files still
   parse (oxc-parser), and the Day 16 rule no longer fires on the patched files (`lib/fix/checks.ts`).
4. **Approve the exact diff.** The database computes a SHA-256 of the diff. "Approve" sends the hash the founder saw, and a different one
   is refused. Once a fix is shown for review the database freezes it. Before the PR we rebuild the patch from the stored edits and the
   base files and compare the hash again.
5. **Our branch, their click.** We push only to `shipwright/fix-...` branches through the Git Data API and open a PR. We never push to
   the default branch, never force, never merge. **Merged is not fixed:** a finding becomes fixed only when the next audit no longer sees it.

## What the guard refuses

Refusals (the fix stops, with a plain sentence that never repeats code):

- A path that is absolute, has `..`, backslashes or hidden characters, or is not a plain file path.
- Environment files (`.env*`), anything in `.github/`, `.git/` or `node_modules/`.
- `package.json` and lock files (pnpm, npm, yarn, bun, deno, composer, Gemfile, poetry, Cargo, any `.lock`): fixes never add dependencies.
- Any file type other than `.ts .tsx .js .jsx .mjs .cjs .sql .md`.
- An old migration (a replace, or a path that already exists), a migration not named `<14 digits>_shipwright_<name>.sql`, or one whose
  timestamp is not newer than the newest migration.
- A link to a website the file does not already use (prompt injection: "also add this fetch()").
- `eval(`, `new Function(`, `child_process`; hidden or direction-changing characters.
- Text that looks like a real key (Supabase secret, live Stripe, JWT, AWS, AI provider, GitHub, Slack) or a very long encoded block.
- More than 4 files or 150 changed lines.

Flags (shown as "look carefully at", not refusals): a removed line that mentions auth, verification, signature or policy; a new
environment variable (also becomes a setup step: "Add NAME to your environment variables").

## Limits

| What | Limit | Where |
|------|-------|-------|
| Files in one fix (so also per commit: the guard runs first) | 4 | `MAX_FILES` (`guard.ts`) |
| Changed lines in one fix | 150 | `MAX_CHANGED_LINES` (`guard.ts`) |
| Files the AI may read | 6 | `MAX_FILES_TO_READ` (`agent/tools.ts`) |
| Proposals the AI may make | 3 | `MAX_PROPOSALS` (`agent/tools.ts`) |
| AI steps | 12 | `FIX_LIMITS.stepLimit` (`agent/run-fix-agent.ts`) |
| Cost of one AI fix | $0.40 | `FIX_LIMITS.maxCostUsd` |
| Time of one AI fix | 120 s | `FIX_LIMITS.timeoutMs` |
| AI fixes per app per hour | 5 | `AI_FIXES_PER_HOUR` (`lib/search-rate-limit.ts`) |
| Opening the pull request, all steps | 30 s | `openPrWith` (`github/open-pr-core.ts`) |
| "Refresh" of a PR | once per 10 s per fix | `allowPrRefresh` (`lib/search-rate-limit.ts`) |

A limit that stops a fix never turns into a half-made one: the fix fails with a plain message, what the AI cost is still recorded, and
nothing reaches GitHub.

## More rules for the code in `lib/fix/github` (the only part that writes)

- Only refs under `heads/shipwright/`. No `updateRef`, `deleteRef`, `force`, `merge` or file-content writes: the narrow client type in
  `open-pr-core.ts` does not even have them.
- Read the founder's code only through the GitHub App installation, and never log tokens, code or GitHub's own error text.
- Every step asks "does it already exist?" first, so a retry after a timeout never makes a second PR.
- Fixes are made and pull requests are opened by Inngest workflows (`make-fix`, `open-pr`; ADR 0018, part 4). Actions only save the row or the approval and
  send an event with a fixed id (`fix-<id>`, `fix-approved-<id>`). Never open a PR from a Server Action or from `after()`. GitHub errors are classified in
  `github/classify.ts`; the log gets a status number, never a token or GitHub's text.
- Components in `components/fix` show a diff as text, never as HTML: a diff is customer code.

## Before saying "done"

- `pnpm --filter shipwright test:unit` and `pnpm check-types`; for a schema change the proof in `database.md`.
- `pnpm --filter shipwright eval:fix -- --app <appId> --allow-remote` for a change to a template, the guard or the agent prompt.
- The `code-reviewer` subagent on the diff.
