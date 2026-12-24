// Fix Packs end by TIME, not by a Stripe event, so somebody has to write "expired" down. The sweeper (inngest/functions/sweep.ts) calls this.
// Access was already right without it: the database checks ends_at when it decides what an app may do.
import "server-only";
import { createAdminClient } from "@/lib/supabase/admin";

// How many entitlements were marked expired. Safe to run twice: the second run finds none.
export async function expireEntitlements(): Promise<number> {
  const { data, error } = await createAdminClient().schema("server").rpc("expire_entitlements");
  // The code only: a database message can quote row data.
  if (error) throw new Error(`expire_entitlements failed (code ${error.code})`);
  return data ?? 0;
}
