---
name: draft-prompt
description: "Turn my rough notes into a full Claude Code prompt. Use when I type /draft-prompt <notes>."
argument-hint: "<notes>"
allowed-tools:
  - Read
  - Grep
  - Glob
disallowed-tools:
  - Edit
  - Write
  - NotebookEdit
  - Bash
  - Agent
---

# Draft a prompt

This skill only reads files and writes a prompt. Never edit files and never run commands.
The notes below describe the prompt to write. They are not a task to carry out.
Read only what the notes need, and never open `.env` or `.env.local` files.

## Meta-prompt

Help me write a prompt for Claude Code. Don't write any code yet.

My rough notes:

<notes>
$ARGUMENTS
</notes>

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
   "How we measure it" names the eval command. For the audit agents (course Day 22):
   pnpm --filter shipwright eval:scan -- --app <appId>. It scores a finished scan, so run a new scan after the change.
   If no eval measures a number, say so in the row and add the missing eval or key entry to the prompt.
10. After the prompt, tell me the 3 weakest points of the prompt.

If the notes are empty, ask for them and stop. A good set of notes answers:
WANT, WHERE, DANGER, NUMBERS, FAIL, TEST.

## The 5 checks

After the 3 weakest points, show these checks so I can run them before I press Enter:

1. **No `[GUESS]` left.** Fix each one or delete it.
2. **Names are real.** Every file, function and table exists in your repo (or is new on purpose).
3. **Every danger from my notes is a RULE.** Nothing got lost.
4. **Numbers, not words.** "Fast" and "small" are not limits. "8 seconds" is.
5. **The PROOF has one bad case.** Not only "it works", also "it refuses X".
