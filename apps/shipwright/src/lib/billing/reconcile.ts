// The real deps of the daily check: the admin client (a cron has no signed-in user) and the Stripe client.
import "server-only";
import { applySubscription } from "@/lib/billing/apply";
import { notifyPastDue } from "@/lib/billing/notify";
import { type ReconcileDeps, type ReconcileResult, reconcileWith } from "@/lib/billing/reconcile-core";
import { getStripe } from "@/lib/billing/stripe";
import { createAdminClient } from "@/lib/supabase/admin";

// Far more than a healthy day ever has (that is zero).
const MOST_ROWS = 500;

const deps: ReconcileDeps = {
  async staleRows(before) {
    const { data, error } = await createAdminClient()
      .from("entitlements")
      .select("org_id, source_ref")
      .eq("provider", "stripe")
      .eq("kind", "guardian")
      .in("status", ["active", "past_due"])
      .lt("ends_at", before)
      .order("ends_at")
      .limit(MOST_ROWS);
    // Only the database's code: its message can quote row data.
    if (error) throw new Error(`could not read the Guardian rows (code ${error.code ?? "unknown"})`);
    // Shuffled: rows that can never be corrected must not stand in front of the others every day.
    return data
      .map((row) => ({ row, at: Math.random() }))
      .sort((a, b) => a.at - b.at)
      .map(({ row }) => ({ orgId: row.org_id, subscriptionRef: row.source_ref }));
  },
  retrieveSubscription: (id) => getStripe().subscriptions.retrieve(id),
  applySubscription,
  notifyPastDue,
  clock: Date.now,
  log: (message) => console.warn(message),
};

// `retrieve` is replaced only by the database test, which has a real database and no Stripe.
export const reconcileGuardians = (retrieve: ReconcileDeps["retrieveSubscription"] = deps.retrieveSubscription): Promise<ReconcileResult> =>
  reconcileWith({ ...deps, retrieveSubscription: retrieve });
