// Shapes shared by the fix code (Day 18). Types only, so server code and client components can both import them.

// The life of one fix, as the database allows it (fix_prs_status_check):
// generating -> awaiting_approval -> approved -> opened -> merged | closed, plus failed, stale and discarded.
export type FixStatus = "generating" | "awaiting_approval" | "approved" | "opened" | "merged" | "closed" | "failed" | "stale" | "discarded";

// "template" = our own exact recipe for a known rule; "agent" = the AI wrote the patch.
export type FixMethod = "template" | "agent";

// How risky the change is for the founder. Same words as the `risk` column.
export type FixRisk = "low" | "medium" | "high";

// One change to one file. `replace` swaps the text in `find` (which must match exactly once) for `replace`;
// `create` makes a new file whose whole text is `replace`.
export type FixEdit = { path: string; kind: "replace" | "create"; find?: string; replace: string };

// The plain-English note for a founder who is not a developer. It becomes the PR description and the review page.
// `risk` here is the sentence ("Medium: other users' names won't show on notes anymore"); the level itself is FixRisk.
export type FixNote = {
  whatWasWrong: string; // 1-2 sentences
  whatWeChanged: string; // 1-2 sentences
  risk: string;
  howToTest: string[]; // 2-4 steps a founder can click
  howToUndo: string; // "Revert this PR", plus the SQL that undoes a migration (a revert does not undo one that already ran)
  setupSteps: string[]; // what to do before merging, for example "Add STRIPE_WEBHOOK_SECRET in Vercel"
  undoSql?: string; // for a migration: the SQL that undoes it, shown in a code block
};

// Did the rule that found the problem still fire after the patch? "n/a" = there is no rule to run: a human has to check it.
export type RuleRerun = "gone" | "still_there" | "n/a";

// What is saved in fix_prs.checks and shown as chips on the review page, plus the flags the guard found.
export type FixChecks = { applies: boolean; parses: boolean; ruleRerun: RuleRerun; flags: string[] };

// What the fix engine saves when the patch is ready for review. The database computes the diff's hash itself.
export type FixDraft = {
  baseSha: string; // the 40-character commit the patch was made from
  edits: FixEdit[]; // 1 to 4
  diff: string; // at most 200,000 characters
  filesChanged: number; // 1 to 4
  linesAdded: number;
  linesRemoved: number;
  note: FixNote;
  risk: FixRisk;
  checks?: FixChecks; // at most 8 KB
  model?: string;
  promptVersion?: string; // for example "fix@1"
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
};
