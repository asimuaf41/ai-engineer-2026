// What one app has paid for, as the page and the paywall need it. Matches the JSON of `public.app_billing(app)` (Day 21).
// The database answers as the signed-in person (security invoker), so row security decides: an app that isn't yours comes back null.
// No server-only import on purpose: the schema is plain data and tests load it directly.
import type { Database } from "@repo/db";
import type { SupabaseClient } from "@supabase/supabase-js";
import { z } from "zod";

// Dates are ISO strings, like everywhere else in our JSON.
const iso = z.string();

export const AppBilling = z.object({
  plan: z.enum(["free", "fix_pack", "guardian"]),
  fixesAllowed: z.boolean(),
  // null = no live Guardian.
  guardian: z
    .object({ status: z.enum(["active", "past_due"]), periodEnd: iso.nullable(), cancelAtPeriodEnd: z.boolean() })
    .nullable(),
  // null = no running Fix Pack.
  fixPack: z.object({ endsAt: iso }).nullable(),
  // A Guardian whose payments Stripe gave up on: no access, but there is still something to manage in the portal.
  unpaid: z.boolean().optional(),
  // A Fix Pack whose payment the bank is reviewing: paused, not for sale again.
  fixPackDisputed: z.boolean().optional(),
  audit: z.object({
    // null = the next audit may start.
    blockedReason: z.enum(["free_limit", "daily_limit", "needs_guardian"]).nullable(),
    nextFreeAuditAt: iso.nullable(),
  }),
});
export type AppBilling = z.infer<typeof AppBilling>;

export class BillingReadError extends Error {
  code: string;

  constructor(code: string | undefined) {
    super(`Could not read billing (code ${code ?? "unknown"})`);
    this.name = "BillingReadError";
    this.code = code ?? "unknown";
  }
}

// `supabase` must be the USER client. null = not your app (or no such app): the same answer for both, so nobody can probe ids.
export async function getAppBilling(supabase: SupabaseClient<Database>, appId: string): Promise<AppBilling | null> {
  const { data, error } = await supabase.rpc("app_billing", { p_app_id: appId });
  if (error) throw new BillingReadError(error.code);
  if (data === null) return null;
  const parsed = AppBilling.safeParse(data);
  // A shape we don't know is an error, not a guess: a wrong "free" here would show a paywall to someone who paid.
  if (!parsed.success) throw new BillingReadError("bad_shape");
  return parsed.data;
}
