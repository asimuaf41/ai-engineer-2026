import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { z } from "zod";
import { FixReview } from "@/components/fix/fix-review";
import { refreshPrState, repoIsPublic } from "@/lib/fix/github/open-pr";
import { loadFixPage } from "@/lib/fix/view";
import { needsPrRefresh } from "@/lib/fix/view-model";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { allowPrRefresh } from "@/lib/search-rate-limit";
import { createClient } from "@/lib/supabase/server";
import { askExpert } from "../../audit/expert-actions";
import { makeFixAction } from "../../audit/fix-actions";
import { approveAndOpenPr, discardFixAction, openPr, refreshFixPr } from "./actions";

export const metadata: Metadata = { title: "Review a fix" };
// "Try again" makes a new fix from this page, and an AI fix keeps running after the response (at most 150 seconds).
export const maxDuration = 180;

// Read as the signed-in person, so the database rules (RLS and column grants) decide what they may see.
export default async function Page({ params }: { params: Promise<{ slug: string; appId: string; fixId: string }> }) {
  const { slug, appId, fixId } = await params;
  const { org, role } = await requireOrg(slug);
  if (!z.uuid().safeParse(appId).success || !z.uuid().safeParse(fixId).success) notFound();

  const db = await createClient();
  const read = () => loadFixPage({ db, slug: org.slug, orgId: org.id, appId, fixId, canManage: (ADMIN_ROLES as readonly string[]).includes(role) });
  let data = await read();
  if (!data) notFound();

  // An open pull request we have not looked at for a while: ask GitHub first. If that fails, the saved state is shown.
  if (needsPrRefresh(data.status, data.prCheckedAt, Date.now()) && (await allowPrRefresh(org.id, fixId)).ok) {
    if ((await refreshPrState({ orgId: org.id, fixId })).ok) data = (await read()) ?? data;
  }
  // The warning before approval: is the pull request going to be readable by everybody?
  if (data.canManage && (data.status === "awaiting_approval" || data.status === "approved")) {
    data = { ...data, repoPublic: await repoIsPublic({ orgId: org.id, appId }) };
  }

  return <FixReview data={data} discard={discardFixAction} makeFix={makeFixAction} askExpert={askExpert} approve={approveAndOpenPr} openPr={openPr} refresh={refreshFixPr} />;
}
