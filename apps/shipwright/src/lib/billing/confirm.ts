"use server";

// "Confirming your payment…" on the billing page. A Server Action is a public endpoint, so everything is checked again here: the person is
// a member of the workspace, the ids are well formed, and (in confirm-core) the Stripe session belongs to this workspace and app.
// The page polls this every 2 seconds, up to 15 times. Applying a payment is safe to repeat, so the webhook can win or lose the race.
import { z } from "zod";
import { applyCheckoutSession } from "@/lib/billing/apply";
import { getAppBilling } from "@/lib/billing/billing";
import { type ConfirmState, confirmCheckoutWith } from "@/lib/billing/confirm-core";
import { getStripe } from "@/lib/billing/stripe";
import { requireOrg } from "@/lib/orgs";
import { SLUG_PATTERN } from "@/lib/slug";
import { createClient } from "@/lib/supabase/server";

const Input = z.object({ slug: z.string().regex(SLUG_PATTERN), appId: z.uuid(), sessionId: z.string().max(300) });

export type ConfirmResult = { state: ConfirmState; plan: "free" | "fix_pack" | "guardian" | null };

const stripeCode = (error: unknown): string | null => (typeof error === "object" && error !== null && "code" in error && typeof error.code === "string" ? error.code : null);

export async function confirmCheckout(slug: string, appId: string, sessionId: string): Promise<ConfirmResult> {
  const parsed = Input.safeParse({ slug, appId, sessionId });
  if (!parsed.success) return { state: "not_yours", plan: null };

  const { org } = await requireOrg(parsed.data.slug);

  const state = await confirmCheckoutWith(
    {
      async retrieveSession(id) {
        try {
          return await getStripe().checkout.sessions.retrieve(id);
        } catch (error) {
          if (stripeCode(error) === "resource_missing") return null;
          throw error;
        }
      },
      apply: (session) => applyCheckoutSession(session),
      log: (message) => console.warn(message),
    },
    { sessionId: parsed.data.sessionId, orgId: org.id, appId: parsed.data.appId },
  );

  // Read the plan again as the signed-in person: the page uses it to know when to stop waiting.
  let plan: ConfirmResult["plan"] = null;
  try {
    plan = (await getAppBilling(await createClient(), parsed.data.appId))?.plan ?? null;
  } catch (error) {
    console.warn(`[billing] confirm: could not read the plan: ${error instanceof Error ? error.name : "unknown"}`);
  }
  return { state, plan };
}
