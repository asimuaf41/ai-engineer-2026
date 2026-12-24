"use server";

// "Manage billing": sends an owner or admin to Stripe's customer portal (cancel at period end, update the card, invoices).
// Plans are per app, so the portal must NOT offer plan switching (set that in the Stripe Dashboard).
// The browser sends only which app; the customer comes from our own table, never from the browser.
import { z } from "zod";
import { stripeErrorName } from "@/lib/billing/stripe";
import { getStripe } from "@/lib/billing/stripe";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { SITE } from "@/lib/site";
import { SLUG_PATTERN } from "@/lib/slug";
import { createAdminClient } from "@/lib/supabase/admin";

const Input = z.object({ slug: z.string().regex(SLUG_PATTERN), appId: z.uuid() });

export type PortalResult = { url: string } | { error: "bad_request" | "admins_only" | "no_customer" | "portal_not_configured" | "unavailable" };

export async function openBillingPortal(slug: string, appId: string): Promise<PortalResult> {
  const parsed = Input.safeParse({ slug, appId });
  if (!parsed.success) return { error: "bad_request" };

  const { org, role } = await requireOrg(parsed.data.slug);
  if (!(ADMIN_ROLES as readonly string[]).includes(role)) return { error: "admins_only" };

  const known = await createAdminClient().from("billing_customers").select("customer_ref").eq("org_id", org.id).maybeSingle();
  if (known.error) {
    console.warn(`[billing] portal: could not read the customer: code=${known.error.code}`);
    return { error: "unavailable" };
  }
  if (!known.data) return { error: "no_customer" };

  try {
    const session = await getStripe().billingPortal.sessions.create({
      customer: known.data.customer_ref,
      return_url: `${SITE.url.replace(/\/$/, "")}/o/${org.slug}/apps/${parsed.data.appId}/billing`,
    });
    return { url: session.url };
  } catch (error) {
    // Stripe says "no configuration" until the portal is saved once in the Dashboard (test mode and live mode are separate).
    const message = error instanceof Error ? error.message : "";
    console.warn(`[billing] portal: could not open: ${stripeErrorName(error)}`);
    return { error: /configuration/i.test(message) ? "portal_not_configured" : "unavailable" };
  }
}
