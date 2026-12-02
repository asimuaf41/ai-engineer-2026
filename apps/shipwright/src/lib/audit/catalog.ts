// The rule catalog: every kind of finding an audit can report, in one place. Pure (no I/O).
// `detector` says who finds it: "rule" = plain code, "agent" = the AI model, "both". The agents only ever report rule ids that
// are listed here for their area (see schema.ts), so a made-up rule id can never be saved.
// A severity the brief did not give (the "*.other" rules) is "medium": my choice, change it here if it should differ.
import type { Severity } from "@repo/ai/shared";

export const AREAS = ["security", "rls", "performance", "ai_cost", "supabase_config"] as const;
export type Area = (typeof AREAS)[number];

export type Detector = "rule" | "agent" | "both";

type Rule = { area: Area; defaultSeverity: Severity; detector: Detector; title: string; why: string };

export const RULES = {
  // --- security ---
  "secrets.committed": {
    area: "security",
    defaultSeverity: "critical",
    detector: "rule",
    title: "A secret key is committed in the code",
    why: "Anyone who can read the repo can use the key. Remove it, rotate it, and keep it in an environment variable.",
  },
  "secrets.public_prefix": {
    area: "security",
    defaultSeverity: "critical",
    detector: "rule",
    title: "A secret is exposed to the browser through a public variable name",
    why: "Variables named NEXT_PUBLIC_ (or VITE_) are copied into the page, so every visitor can read the value.",
  },
  "secrets.service_key_client": {
    area: "security",
    defaultSeverity: "critical",
    detector: "rule",
    title: "A database admin key is used in browser code",
    why: "An admin (service role) key skips every access rule. In the browser, any visitor can read or change all data.",
  },
  "webhook.no_signature": {
    area: "security",
    defaultSeverity: "critical",
    detector: "agent",
    title: "A webhook does not check who sent it",
    why: "Without a signature check, anyone can call the address and pretend to be the payment or sign-in provider.",
  },
  "auth.route_unprotected": {
    area: "security",
    defaultSeverity: "high",
    detector: "agent",
    title: "A page or API route works without signing in",
    why: "A route that should be private answers anyone, so visitors can reach data or actions meant for users.",
  },
  "auth.idor": {
    area: "security",
    defaultSeverity: "high",
    detector: "agent",
    title: "A signed-in user can open another user's data by changing an id",
    why: "The route trusts the id in the address and never checks it belongs to the person asking.",
  },
  "security.other": {
    area: "security",
    defaultSeverity: "medium",
    detector: "agent",
    title: "Another security problem",
    why: "A security weakness that is not one of the named rules. The summary explains what it is.",
  },

  // --- rls (database access rules) ---
  "rls.disabled": {
    area: "rls",
    defaultSeverity: "critical",
    detector: "rule",
    title: "A table has no row level security",
    why: "Without it, anyone with the public key can read or change every row in the table.",
  },
  "rls.policy_always_true": {
    area: "rls",
    defaultSeverity: "high",
    detector: "rule",
    title: "An access rule lets everyone in",
    why: "A policy that is always true turns security on but protects nothing.",
  },
  "rls.user_metadata_in_policy": {
    area: "rls",
    defaultSeverity: "high",
    detector: "rule",
    title: "An access rule trusts data the user can edit",
    why: "User metadata can be changed by the user, so a rule based on it can be talked around.",
  },
  "rls.definer_no_search_path": {
    area: "rls",
    defaultSeverity: "medium",
    detector: "rule",
    title: "A privileged database function has no fixed search path",
    why: "A function that runs with extra rights should pin its search path, or a user can trick it into using their own objects.",
  },
  "rls.privilege_escalation": {
    area: "rls",
    defaultSeverity: "high",
    detector: "agent",
    title: "A user can give themselves more rights",
    why: "An update or function lets a normal user change their own role or another person's membership.",
  },
  "rls.other": {
    area: "rls",
    defaultSeverity: "medium",
    detector: "agent",
    title: "Another database access problem",
    why: "A weakness in the database access rules that is not one of the named rules.",
  },

  // --- performance ---
  "perf.missing_fk_index": {
    area: "performance",
    defaultSeverity: "medium",
    detector: "rule",
    title: "A foreign key has no index",
    why: "Looking up rows by that column scans the whole table, which gets slow as data grows.",
  },
  "perf.n_plus_one": {
    area: "performance",
    defaultSeverity: "medium",
    detector: "agent",
    title: "A loop makes one database call per item",
    why: "Ten items mean eleven calls; a thousand items mean a thousand and one. The page slows down as data grows.",
  },
  "perf.no_pagination": {
    area: "performance",
    defaultSeverity: "medium",
    detector: "agent",
    title: "A list loads every row at once",
    why: "With no limit or paging, a growing table makes the page slow and can run out of memory.",
  },
  "perf.other": {
    area: "performance",
    defaultSeverity: "medium",
    detector: "agent",
    title: "Another performance problem",
    why: "Something that will get slow or costly as the app grows, and is not one of the named rules.",
  },

  // --- ai_cost ---
  "ai.no_max_tokens": {
    area: "ai_cost",
    defaultSeverity: "medium",
    detector: "rule",
    title: "An AI call has no limit on the answer length",
    why: "Without a cap, one long answer can cost far more than expected.",
  },
  "ai.no_rate_limit": {
    area: "ai_cost",
    defaultSeverity: "high",
    detector: "agent",
    title: "An AI route has no limit per person",
    why: "Anyone can call it again and again, so one visitor (or a bot) can run up the AI bill.",
  },
  "ai.called_on_keystroke": {
    area: "ai_cost",
    defaultSeverity: "medium",
    detector: "agent",
    title: "An AI call runs on every keystroke",
    why: "Calling the model while someone types sends many paid requests for one question.",
  },
  "ai.expensive_model": {
    area: "ai_cost",
    defaultSeverity: "low",
    detector: "agent",
    title: "A large, costly model is used for a simple job",
    why: "A smaller model would do the same job for a fraction of the price.",
  },
  "ai.other": {
    area: "ai_cost",
    defaultSeverity: "medium",
    detector: "agent",
    title: "Another AI cost problem",
    why: "A way the AI bill could grow more than expected that is not one of the named rules.",
  },

  // --- supabase_config (the project's sign-in settings in supabase/config.toml, and the auth code that uses them) ---
  "supabase.email_confirmation_off": {
    area: "supabase_config",
    defaultSeverity: "high",
    detector: "agent",
    title: "People can sign up with an email they don't own",
    why: "With email confirmation off, anyone can create an account with someone else's address, and no one checks that it is theirs.",
  },
  "supabase.weak_password_policy": {
    area: "supabase_config",
    defaultSeverity: "medium",
    detector: "agent",
    title: "Passwords can be very short or simple",
    why: "A very short minimum length, or no rules about the kinds of characters, makes accounts easy to guess.",
  },
  "supabase.redirect_url_unsafe": {
    area: "supabase_config",
    defaultSeverity: "high",
    detector: "agent",
    title: "Sign-in can send people to any website",
    why: "A wildcard redirect address, or a redirect taken from the request, lets an attacker send a signed-in person (and their login link) to a site they control.",
  },
  "supabase.other": {
    area: "supabase_config",
    defaultSeverity: "medium",
    detector: "agent",
    title: "Another sign-in setting problem",
    why: "A weak sign-in setting that is not one of the named rules. The summary explains what it is.",
  },
} as const satisfies Record<string, Rule>;

export type RuleId = keyof typeof RULES;

// Typed per area, so schema.ts can hand each list to z.enum (which needs a non-empty tuple).
export const RULE_IDS = {
  security: ["secrets.committed", "secrets.public_prefix", "secrets.service_key_client", "webhook.no_signature", "auth.route_unprotected", "auth.idor", "security.other"],
  rls: ["rls.disabled", "rls.policy_always_true", "rls.user_metadata_in_policy", "rls.definer_no_search_path", "rls.privilege_escalation", "rls.other"],
  performance: ["perf.missing_fk_index", "perf.n_plus_one", "perf.no_pagination", "perf.other"],
  ai_cost: ["ai.no_max_tokens", "ai.no_rate_limit", "ai.called_on_keystroke", "ai.expensive_model", "ai.other"],
  supabase_config: ["supabase.email_confirmation_off", "supabase.weak_password_policy", "supabase.redirect_url_unsafe", "supabase.other"],
} as const satisfies Record<Area, readonly RuleId[]>;

export type RuleIdOf<A extends Area> = (typeof RULE_IDS)[A][number];

export function ruleIdsFor<A extends Area>(area: A): (typeof RULE_IDS)[A] {
  return RULE_IDS[area];
}
