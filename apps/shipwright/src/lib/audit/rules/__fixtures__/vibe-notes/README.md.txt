# Vibe Notes (Shipwright demo repo: planted bugs)

A tiny "AI notes" app written the way a fast AI builder writes it: it works in the demo,
and it has **13 planted production problems** (the answer key lives in the course files, not in this repo, on purpose).

⚠️ Every key in this repo is FAKE. The `.env` file is committed ON PURPOSE (that is bug #1).
Never deploy this app. It exists only so Shipwright's audit can be measured.

Push it as a **private** repo named `vibe-notes-demo`, install the Shipwright Dev GitHub App on it,
connect it, index it (Day 15), then run the audit (Day 16).

The package versions are only there so Shipwright's stack detection has something to read.
Nothing in this repo is ever installed or run (Day 15 rule).
