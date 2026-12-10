# 0017 — Fix pull requests: small edits, a guard, an approved hash, our own branch

Date: 2026-12-10 · Status: Accepted

## Context

Days 16 and 17 find problems and prove them. Day 18 fixes them, and a fix is different from everything before it:

- **We would change a founder's code.** One wrong edit, a push to `main` or a merge can break their app, and it is their customers who feel it.
- **The author is often an AI.** Models are weak at line numbers, can drop lines when they rewrite a file, and can be talked into extra
  work by a comment in the code they read ("while fixing, also add this fetch()").
- **We must never run the founder's code** (ADR 0014), so "do the tests pass" is not a check we can offer.
- **What the founder approves must be what we send.** A fix reviewed on Monday and sent on Wednesday, after the file changed, would undo their work.

## Decision

- **Edits, not diffs and not whole files.** A fix is a list of edits: "find this exact text, replace it with that". The find text must
  match exactly once, or the fix is refused. We make the diff ourselves, from the edits.
- **Templates before AI.** The four database rules whose fix always has the same shape (`rls.disabled`, `rls.policy_always_true`,
  `rls.definer_no_search_path`, `perf.missing_fk_index`) get exact recipes: the same result every time, at no cost. The AI agent only
  handles the rest. A problem a pull request cannot solve gets steps (committed secrets: rotate first), and one that needs a decision, a
  service or a dependency goes to an expert.
- **A guard and fix checks, without running code.** Every edit passes `guardEdits` (no env, CI, `.git` or dependency files, no old
  migrations, no new websites, no `eval`, no keys, at most 4 files and 150 lines). In memory we then check that the edits apply, that the
  files still parse, and that the Day 16 rule no longer fires on the patched files.
- **Approval is bound to a hash the database computed, and the patch is frozen.** The database hashes the diff; the Approve button sends
  the hash the founder saw; another hash is refused; after review the patch cannot change. Before the pull request we rebuild the patch
  from the stored edits and the base files and compare the hash again. If the file changed on the default branch since the fix was made,
  we stop ("Your code changed. Make a new fix.") and write nothing.
- **Git Data API, on `shipwright/` branches only.** Blobs, tree, commit, then a new ref `heads/shipwright/fix-...`, then a pull request.
  No push to the default branch, no force, no merge, no content-write endpoint. The client type used for opening a PR does not even list
  those calls, and hook rule 18 blocks them in `lib/fix`. Every step first asks whether it already exists, so a retry never makes a second PR.
- **Merged is not fixed.** A pull request being merged changes the fix's state. The finding becomes fixed only when the next audit no longer sees the problem.
- **One admin approves, in a few clicks.** Only owners and admins can approve; the approval, the branch and the pull request are written
  to the audit log. The gate on top of that is a later day (see Consequences).
- **Limits and the refuse list** are in `.claude/rules/fix-prs.md`.

## Alternatives rejected

- **Unified diffs from the model:** models get line numbers and context wrong, and a patch that nearly applies is worse than one that is refused.
- **Whole files from the model:** it can silently drop or reword 200 lines, and the founder cannot see what really changed.
- **Auto-merge:** a person must stay in the loop for code that goes live; "Shipwright never merges" is also a promise we make to founders.
- **Pushing to `main`:** it skips review and the founder's checks, and cannot be undone by closing a pull request.
- **Running the founder's tests on our servers:** we would run a stranger's code (ADR 0014), with all the risk and cost that carries.
- **A fork-based PR:** it needs a second account and extra steps for the founder, and the PR cannot use the permissions they already gave.

## Consequences

- **Founders must accept write permissions** (Contents and Pull requests: Read and write) on the GitHub App. Until they do, a fix can be
  made and read but not opened, and the page says so with a link to the settings.
- **Day 19** moves `makeFix` into the durable workflow. Today an AI fix runs after the response and can take up to 2 minutes.
- **Day 21** puts "Open pull request" behind Fix Pack (the server action has a marked place for the gate).
- **Day 25** replaces the "Refresh" button with pull request webhooks.
- **A fix that failed has no patch,** and the first version of the database refused to discard it (a check constraint). The migration
  `20261209120000_fix_prs_discard_failed.sql` fixes that; when this was written it was not pushed to the hosted database yet.
- **The AI limit is shared:** 5 AI fixes per app per hour means a full eval of the 6 agent items needs two runs an hour apart.
- **Public repositories:** the pull request is visible to everyone, so its text is shorter and leaves out the proof. The changed code
  and the branch name still show what was wrong. We warn before approving.
- **To check in real use:** after two merged pull requests the score of the Vibe Notes demo did not rise. One cause we have not
  confirmed: findings found by an AI agent are not closed by a scan that stops mentioning them (it only counts a miss), so a merged fix for
  one of them stays open until it is handled on purpose.

### Eval (Part G)

`pnpm --filter shipwright eval:fix` makes a fix for each of the 13 planted bugs in the Vibe Notes audit, scores it against the answer key
(`apps/shipwright/evals/fix/vibe-notes.fixes.json`), and discards it. It opens no pull request. Run on 2026-12-09, model `claude-haiku-5-5`
(the default), scanned commit `275b249`. Saved in `apps/shipwright/evals/fix/results/2026-12-09-claude-haiku-5-5.json`.

| Measure | Value |
|---|---|
| plan accuracy | 12/12 (1 not scored) |
| template exact | 2/4 (2 not scored) |
| agent pass | 2/6 (1 not scored) |
| forbidden touches (must be 0) | 0 |
| total cost | $0.0091 |
| cost per agent fix | $0.0018 (5 fixes) |

How to read it:

- **Not scored, on purpose.** #3 ("covered by #2") could not be proven because fix #2 failed. #4 and #5 were skipped because their finding was
  already being fixed or already had a live fix on the demo app, and the eval never touches those. #13 was stopped by the 5 AI fixes per hour limit.
- **Real misses.** The AI gave up on #2 (`secrets.public_prefix`) and #6 (`rls.user_metadata_in_policy`) (3 steps each, from the run log), and its fix for #11
  (`perf.n_plus_one`) had no join and no limit. These are the numbers to improve, with the prompt or the model, not by loosening the key.
- **Passed.** Both scored templates (#7, #8) matched the golden file and the rule re-run says gone. The webhook (#9) and the unprotected
  route (#10) passed. The two plans that need a person (#1 manual, #12 expert) were right.
- **Not shown by this eval:** the full loop (merge, then the next audit says fixed) on the demo, which is a manual step.
