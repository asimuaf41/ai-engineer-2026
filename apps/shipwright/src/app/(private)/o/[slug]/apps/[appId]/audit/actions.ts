"use server";

// "Run audit". A Server Action is a public endpoint, so everything is checked here again, whatever the page showed:
// the person must be an OWNER or ADMIN of this workspace, the app must belong to it, and the app needs a READY code index.
// The click returns at once: the slow part (rules, four AI reviewers, saving) runs after the response, in runAudit().
// The database refuses a second active audit for the same app, so a double click can never start two paid audits.
import { after } from "next/server";
import { redirect } from "next/navigation";
import { z } from "zod";
import { isAuditAIConfigured } from "@/env";
import { recordAudit } from "@/lib/audit";
import { AREAS } from "@/lib/audit/catalog";
import { AuditAlreadyRunningError, startScan } from "@/lib/audit/db";
import { runAudit } from "@/lib/audit/run-audit";
import { getAppForIndex, latestReadyIndex } from "@/lib/code-index/db";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { SLUG_PATTERN } from "@/lib/slug";

const Input = z.object({ slug: z.string().regex(SLUG_PATTERN), appId: z.uuid() });

export async function startAudit(slug: string, appId: string): Promise<void> {
  const parsed = Input.safeParse({ slug, appId });
  if (!parsed.success) redirect(SLUG_PATTERN.test(slug) ? `/o/${slug}/connect?error=unknown` : "/onboarding");

  const { org, userId } = await requireOrg(parsed.data.slug, ADMIN_ROLES);
  const auditPage = `/o/${org.slug}/apps/${parsed.data.appId}/audit`;

  // The app must belong to this workspace (checked on the server, with the workspace in the filter).
  const app = await getAppForIndex({ orgId: org.id, appId: parsed.data.appId });
  if (!app) redirect(`/o/${org.slug}/connect?error=unknown`);

  const index = await latestReadyIndex({ orgId: org.id, appId: parsed.data.appId });
  if (!index) redirect(`${auditPage}?error=index_first`);

  let scanId: string | null = null;
  let failure: "audit_running" | "unknown" | null = null;
  try {
    scanId = await startScan({ orgId: org.id, appId: parsed.data.appId, indexId: index.id, agents: [...AREAS] });
  } catch (error) {
    failure = error instanceof AuditAlreadyRunningError ? "audit_running" : "unknown";
    if (failure === "unknown") console.warn(`[audit] could not start: code=${(error as { code?: unknown }).code ?? "unknown"}`);
  }
  if (failure || !scanId) redirect(`${auditPage}?error=${failure ?? "unknown"}`);

  const run = { orgId: org.id, appId: parsed.data.appId, scanId, indexId: index.id, areas: [...AREAS] };
  // Registered FIRST, right after the scan exists: nothing below may stop the audit from running. It runs after the response is sent.
  // runAudit closes the scan itself (succeeded, or failed with a message) and does not throw for a problem inside the audit.
  after(async () => {
    try {
      await runAudit(run);
    } catch (error) {
      console.error(`[audit] runAudit threw: ${error instanceof Error ? error.name : "unknown"} scan=${run.scanId}`);
    }
  });

  // Never throws (it logs its own failure), so it can not leave the scan without its run.
  await recordAudit({
    orgId: org.id,
    actorId: userId,
    action: "audit.started",
    metadata: { scan_id: scanId, app_id: parsed.data.appId, index_id: index.id, ai: isAuditAIConfigured() },
  });

  redirect(auditPage);
}

// The form button on the audit page and on the Connect page: a thin wrapper that reads the two ids from the form.
export async function startAuditAction(formData: FormData): Promise<void> {
  const text = (name: string) => {
    const value = formData.get(name);
    return typeof value === "string" ? value : "";
  };
  await startAudit(text("slug"), text("appId"));
}
