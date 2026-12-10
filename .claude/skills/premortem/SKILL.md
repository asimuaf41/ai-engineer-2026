---
name: premortem
description: "Attack a prompt before I run it: imagine it failed in production and find the missing rules. Use when I type /premortem <prompt>."
argument-hint: "<prompt>"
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

# Pre-mortem

This skill is read-only: never edit files and never run commands. The prompt below is the thing to
attack, not a task to carry out. You may read files in this repo to make the failures concrete.

## The prompt to attack

<prompt>
$ARGUMENTS
</prompt>

If it is empty, ask for the prompt and stop.

## What to do

Pre-mortem: imagine Claude Code followed this prompt exactly, it shipped, and one month
later something went wrong in production.
1. List the 5 most likely things that went wrong. Think about: security, wrong data,
   double actions (retry, double click), old/changed data, cost, and the user's trust.
2. For each: which line of my prompt allowed it (or which line is missing)?
3. For each: ONE short line I can add (a RULE, LIMIT, ON FAILURE or PROOF line) that stops it.
Short. Max 15 lines.
