import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { LiveChecksCard } from "@/components/settings/live-checks-card";
import { findConnection } from "@/lib/connect/load";
import { databaseStatus } from "@/lib/live/settings-view";
import { sandboxAppId } from "@/lib/live/sandbox-site";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { createClient } from "@/lib/supabase/server";
import { saveLiveSettings, verifySiteAction } from "./actions";

export const metadata: Metadata = { title: "App settings" };

// Read as the signed-in person: the database rules (RLS) decide what they may see. Members get the card read-only, and this page does not
// send them the key or token. (The database lets any member read those columns; the key is public by design and the token alone proves nothing.)
export default async function Page({ params }: { params: Promise<{ slug: string; appId: string }> }) {
  const { slug, appId } = await params;
  const { org, role } = await requireOrg(slug);
  if (!z.uuid().safeParse(appId).success) notFound();

  const db = await createClient();
  const app = await db
    .from("apps")
    .select("id, repo_full_name, production_url, supabase_publishable_key, live_checks_enabled, site_verified_at, site_verify_token, supabase_project_ref")
    .eq("id", appId)
    .eq("org_id", org.id)
    .maybeSingle();
  if (app.error) throw new Error(`Could not read the app (code ${app.error.code}).`);
  if (!app.data) notFound();

  const canManage = (ADMIN_ROLES as readonly string[]).includes(role);
  const supabase = await findConnection(db, org.id, "supabase_oauth");

  return (
    <LiveChecksCard
      data={{
        slug: org.slug,
        appId,
        repoFullName: app.data.repo_full_name,
        canManage,
        productionUrl: app.data.production_url,
        publicKey: canManage ? app.data.supabase_publishable_key : null,
        hasPublicKey: app.data.supabase_publishable_key !== null,
        enabled: app.data.live_checks_enabled,
        verifiedAt: app.data.site_verified_at,
        verifyToken: canManage ? app.data.site_verify_token : null,
        database: databaseStatus({ isSandbox: sandboxAppId() === appId, hasActiveConnection: supabase?.status === "active", hasProject: app.data.supabase_project_ref !== null }),
      }}
      save={saveLiveSettings}
      verify={verifySiteAction}
    />
  );
}
