// "/billing/start?plan=..." (Day 21, part F): where does a buy button on /pricing lead? Pure, so tests load it.
// Signed out is handled by the page (login, then back). Here: which plan, and which app.
export const START_PLANS = ["fix_pack", "guardian", "expert"] as const;
export type StartPlan = (typeof START_PLANS)[number];

export type StartApp = { orgSlug: string; appId: string; name: string };

// `plan` comes from the address: anything that is not exactly one of ours is null (the page answers 404).
export function parseStartPlan(value: unknown): StartPlan | null {
  const text = Array.isArray(value) ? value[0] : value;
  return START_PLANS.find((plan) => plan === text) ?? null;
}

// Each plan lands on its own spot of the billing page (the Expert box has its own section).
const ANCHOR: Record<StartPlan, string> = { fix_pack: "#fix-pack", guardian: "#guardian", expert: "#expert" };

export const billingHref = (app: StartApp, plan: StartPlan): string => `/o/${app.orgSlug}/apps/${app.appId}/billing${ANCHOR[plan]}`;

export type StartDestination =
  | { kind: "no_apps" } // nothing to buy for yet: connect an app first
  | { kind: "redirect"; href: string } // exactly one app: go straight to it
  | { kind: "pick"; apps: StartApp[] }; // several: the person chooses

export function startDestination(plan: StartPlan, apps: readonly StartApp[]): StartDestination {
  const [only, ...rest] = apps;
  if (!only) return { kind: "no_apps" };
  if (rest.length === 0) return { kind: "redirect", href: billingHref(only, plan) };
  return { kind: "pick", apps: [...apps] };
}

export const START_TITLE: Record<StartPlan, string> = {
  fix_pack: "Which app is the Fix Pack for?",
  guardian: "Which app is Guardian for?",
  expert: "Which app should the expert look at?",
};
