// How each kind of finding gets fixed (Day 18). Pure: no I/O.
//
//   template  our own exact recipe, no AI, $0 (when it cannot apply safely, the person is offered the AI)
//   agent     the AI writes the patch
//   manual    no pull request can solve it: we show steps
//   expert    a human has to decide: "Ask an expert"
export type FixPlan = "template" | "agent" | "manual" | "expert";

export const FIX_PLAN: Readonly<Record<string, FixPlan>> = {
  "rls.disabled": "template",
  "rls.policy_always_true": "template",
  "rls.definer_no_search_path": "template",
  "perf.missing_fk_index": "template",
  "secrets.committed": "manual",
  "ai.no_rate_limit": "expert",
  "rls.privilege_escalation": "expert",
};

// Everything that is not in the table goes to the agent.
export function planFor(ruleId: string): FixPlan {
  return FIX_PLAN[ruleId] ?? "agent";
}

// What a template says when it can't apply. It is saved as the fix's error, and it is what opens the AI button for that finding.
export const TEMPLATE_GAVE_UP = "Our ready-made recipe can't fix this one safely. You can ask the AI to suggest a fix. Nothing was changed.";

// The plan for ONE finding, knowing its newest fix. A template rule moves to the AI only after its template gave up (or the AI has
// already been used for it). The server decides this itself: a click can never pick the paid path.
export function methodFor(ruleId: string, newest: { method: string; error: string | null } | null | undefined): FixPlan {
  const plan = planFor(ruleId);
  if (plan === "template" && newest && (newest.method === "agent" || newest.error === TEMPLATE_GAVE_UP)) return "agent";
  return plan;
}

export const TOO_MANY_AI_FIXES = "You've asked for many fixes. Try again in an hour.";

// Only these findings can start a fix: a fixed, dismissed or already-being-fixed one cannot.
export function canStartFix(status: string): boolean {
  return status === "open" || status === "proven";
}

// The three steps for a committed secret. A pull request cannot undo it: the keys are already in git history.
export const SECRET_STEPS = [
  "Rotate every key that was in the file (Supabase, Stripe, OpenAI and any other). Old keys must stop working.",
  "Delete the .env file from your repo and add .env to .gitignore.",
  "Put the new keys in your hosting settings (for example Vercel environment variables).",
] as const;

// One patch of these rules fixes EVERY open finding of that rule in the app (the index fix adds all missing indexes). So a fix that is
// already active for one of them is the answer for the others too, or we would make the same migration twice.
export function sharesOnePatch(ruleId: string): boolean {
  return ruleId === "perf.missing_fk_index";
}

// A fix still "generating" after this long is dead (the database fails it when the next one starts), so it must not block anything.
export const STUCK_AFTER_MS = 10 * 60 * 1000;

export function isLiveFix(fix: { status: string; createdAt: string }, now: number): boolean {
  if (fix.status === "generating") return now - Date.parse(fix.createdAt) < STUCK_AFTER_MS;
  return fix.status === "awaiting_approval" || fix.status === "approved" || fix.status === "opened";
}

// Does a shared index patch really cover this column ("table.column")? A finding that appeared after the patch was made is not covered,
// and must still be able to get its own fix. No diff yet (still being made) counts as covered, so two are not started side by side.
export function patchCovers(symbol: string | null, diff: string | null): boolean {
  const [table, column] = (symbol ?? "").split(".");
  if (!table || !column) return false;
  return diff === null || diff.includes(` on public.${table} (${column});`);
}
