import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { BillingScreen } from "@/components/billing/billing-screen";
import { WidgetBoundary } from "@/components/dashboard/widget-boundary";
import { getAppBilling } from "@/lib/billing/billing";
import { startCheckout } from "@/lib/billing/checkout";
import { confirmCheckout } from "@/lib/billing/confirm";
import { SESSION_ID } from "@/lib/billing/confirm-core";
import { requestExpert } from "@/lib/billing/expert";
import { openBillingPortal } from "@/lib/billing/portal";
import { billingView, type ExpertRow } from "@/lib/billing/view-model";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Billing" };

// The plan of ONE app. Read as the signed-in person (the database rules decide what they may see): not a member, or an app that isn't
// yours, is a plain 404. No fetch to our own API: the server component reads the same helper the API would.
// A failed read is an error card with "Try again", never a guessed "free" (that would show a paywall to someone who paid).
export default async function Page({ params, searchParams }: { params: Promise<{ slug: string; appId: string }>; searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { slug, appId } = await params;
  const { org, role } = await requireOrg(slug);
  if (!z.guid().safeParse(appId).success) notFound();
  const query = await searchParams;
  // ?checkout=cs_... comes back from Stripe. Anything that doesn't look like a session id is ignored.
  const checkout = typeof query.checkout === "string" && SESSION_ID.test(query.checkout) ? query.checkout : null;

  return (
    <WidgetBoundary title="your billing">
      <Billing slug={org.slug} orgId={org.id} appId={appId} isAdmin={(ADMIN_ROLES as readonly string[]).includes(role)} sessionId={checkout} />
    </WidgetBoundary>
  );
}

async function Billing({ slug, orgId, appId, isAdmin, sessionId }: { slug: string; orgId: string; appId: string; isAdmin: boolean; sessionId: string | null }) {
  const db = await createClient();
  const billing = await getAppBilling(db, appId); // throws on a read problem: the error card shows
  if (!billing) notFound();

  const app = await db.from("apps").select("repo_full_name").eq("id", appId).eq("org_id", orgId).maybeSingle();
  if (app.error) throw new Error(`Could not read the app (code ${app.error.code}).`);
  if (!app.data) notFound();

  const requests = await db
    .from("expert_requests")
    .select("id, message, status, quote_cents, quote_note, paid_at, created_at")
    .eq("app_id", appId)
    .eq("org_id", orgId)
    .order("created_at", { ascending: false })
    .limit(20);
  const rows: ExpertRow[] = (requests.data ?? []).map((row) => ({
    id: row.id,
    message: row.message,
    status: row.status as ExpertRow["status"],
    quoteCents: row.quote_cents,
    quoteNote: row.quote_note,
    paidAt: row.paid_at,
    createdAt: row.created_at,
  }));
  if (requests.error) console.warn(`[billing] could not read expert requests: code=${requests.error.code}`);

  return (
    <BillingScreen
      slug={slug}
      appId={appId}
      appName={app.data.repo_full_name}
      view={billingView(billing, isAdmin)}
      rows={rows}
      loadFailed={requests.error !== null}
      sessionId={sessionId}
      canRequestExpert={isAdmin}
      actions={{ checkout: startCheckout, confirm: confirmCheckout, portal: openBillingPortal.bind(null, slug, appId), request: requestExpert }}
    />
  );
}
