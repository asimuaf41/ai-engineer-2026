import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { AuditView } from "@/components/audit/audit-view";
import { loadAuditPage } from "@/lib/audit/view";
import { latestReadyIndex } from "@/lib/code-index/db";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { createClient } from "@/lib/supabase/server";
import { startAuditAction, stopAudit } from "./actions";
import { askExpert } from "./expert-actions";
import { makeFixAction } from "./fix-actions";
import { recheckFinding } from "./recheck-actions";
import { setFindingStatus } from "./status-actions";

export const metadata: Metadata = { title: "Audit" };

type SearchParams = { error?: string | string[]; next?: string | string[] };

// Read as the signed-in person: the database rules (RLS) decide what they may see. The code itself is never read here.
export default async function Page({ params, searchParams }: { params: Promise<{ slug: string; appId: string }>; searchParams: Promise<SearchParams> }) {
  const { slug, appId } = await params;
  const query = await searchParams;
  const { org, role } = await requireOrg(slug);
  if (!z.uuid().safeParse(appId).success) notFound();

  const db = await createClient();
  const app = await db.from("apps").select("id, repo_full_name, live_checks_enabled").eq("id", appId).eq("org_id", org.id).maybeSingle();
  if (app.error) throw new Error(`Could not read the app (code ${app.error.code}).`);
  if (!app.data) notFound();

  const ready = await latestReadyIndex({ orgId: org.id, appId });
  const data = await loadAuditPage({
    db,
    slug: org.slug,
    orgId: org.id,
    appId,
    repoFullName: app.data.repo_full_name,
    canManage: (ADMIN_ROLES as readonly string[]).includes(role),
    hasReadyIndex: ready !== null,
    liveEnabled: app.data.live_checks_enabled,
  });

  // ?next= is the date of the next free audit (set by "Run audit" when the limit is reached). It comes from the address, so it must be a real date.
  const nextRaw = Array.isArray(query.next) ? query.next[0] : query.next;
  const nextFreeAuditAt = z.iso.datetime({ offset: true }).safeParse(nextRaw).success ? (nextRaw ?? null) : null;
  return <AuditView data={data} errorValue={query.error} nextFreeAuditAt={nextFreeAuditAt} start={startAuditAction} stop={stopAudit} setStatus={setFindingStatus} askExpert={askExpert} recheck={recheckFinding} makeFix={makeFixAction} />;
}
