// The plan of the demo app, shown read-only in Settings. Demo data for now: Day 26 reads the real plan from the account.
// This app never sells anything (store rules), so there is no price and no link out of the app here.
export type PlanId = "free" | "fix_pack" | "guardian";

export const PLAN_NAME: Record<PlanId, string> = {
  free: "Free",
  fix_pack: "Fix Pack",
  guardian: "Guardian",
};

export const DEMO_APP = { name: "Vibe Notes", plan: "guardian" } as const satisfies { name: string; plan: PlanId };

// Does this plan include one-tap fixes? (Day 26: the locked Fix it button shows FIX_LOCKED_TEXT when this is false.)
export const planIncludesFixes = (plan: PlanId): boolean => plan !== "free";
