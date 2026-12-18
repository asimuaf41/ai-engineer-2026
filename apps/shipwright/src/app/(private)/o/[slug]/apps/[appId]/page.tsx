import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { WidgetBoundary } from "@/components/dashboard/widget-boundary";
import { ReportView } from "@/components/report/report-view";
import { CodeIndexError, latestReadyIndex } from "@/lib/code-index/db";
import { ADMIN_ROLES, requireOrg, type OrgRole } from "@/lib/orgs";
import { loadAppHome } from "@/lib/report/home";
import { createClient } from "@/lib/supabase/server";
import { makeFixAction } from "./audit/fix-actions";
import { startAuditAction, stopAudit } from "./audit/actions";

export const metadata: Metadata = { title: "App overview" };

// The app's home page. The report is read as the signed-in person (the database rules decide what they may see); not a member, or no
// such app, is a plain 404. If reading the report fails, only this card shows "Couldn't load your report" with a Try again button.
export default async function Page({ params }: { params: Promise<{ slug: string; appId: string }> }) {
  const { slug, appId } = await params;
  const { org, role } = await requireOrg(slug);
  if (!z.guid().safeParse(appId).success) notFound();

  return (
    <WidgetBoundary title="your report">
      <Report slug={org.slug} orgId={org.id} appId={appId} role={role} />
    </WidgetBoundary>
  );
}

async function Report({ slug, orgId, appId, role }: { slug: string; orgId: string; appId: string; role: OrgRole }) {
  const db = await createClient();
  // Only people who can start an audit need to know if a code index is ready (it decides which button they see).
  const canManage = (ADMIN_ROLES as readonly string[]).includes(role);
  // Only the "Run audit" button needs this answer. If reading it fails, the report must still load: the button then shows
  // disabled with "Index your code first". fail() in code-index/db.ts has already logged why (code, name, message).
  let hasReadyIndex = false;
  if (canManage) {
    try {
      hasReadyIndex = (await latestReadyIndex({ orgId, appId })) !== null;
    } catch (error) {
      if (!(error instanceof CodeIndexError)) throw error;
    }
  }
  const data = await loadAppHome({ db, slug, orgId, appId, canManage, hasReadyIndex });
  if (!data) notFound();
  return <ReportView data={data} slug={slug} appId={appId} start={startAuditAction} stop={stopAudit} makeFix={makeFixAction} />;
}
