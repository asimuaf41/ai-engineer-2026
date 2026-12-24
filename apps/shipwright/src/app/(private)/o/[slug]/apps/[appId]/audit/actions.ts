"use server";

// "Run audit". A Server Action is a public endpoint, so everything is checked here again, whatever the page showed:
// the person must be an OWNER or ADMIN of this workspace, the app must belong to it, and the app needs a READY code index.
// The click returns at once: it only QUEUES the audit and sends an event. The slow part (rules, five AI reviewers, saving) is a durable
// Inngest workflow (src/inngest/functions/audit.ts) that resumes after a crash or a deploy.
// The database refuses a second active audit for the same app, so a double click can never start two paid audits.
import { notFound, redirect } from "next/navigation";
import { z } from "zod";
import { isAuditAIConfigured } from "@/env";
import { inngest } from "@/inngest/client";
import { auditCancelRequested, auditRequested } from "@/inngest/events";
import { recordAudit } from "@/lib/audit";
import { AUDIT_STEPS } from "@/lib/audit/audit-steps";
import { AREAS } from "@/lib/audit/catalog";
import { AuditAlreadyRunningError } from "@/lib/audit/db";
import { getAppBilling } from "@/lib/billing/billing";
import { AuditLimitError, BillingFailedError, NeedsPlanError, auditLimitResult, billingFailedResult, needsPlanResult, type AuditLimitResult, type BillingFailedResult, type NeedsPlanResult } from "@/lib/billing/errors";
import type { StopResult } from "@/lib/audit/view-model";
import { getAppForIndex, latestReadyIndex } from "@/lib/code-index/db";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { RunForbiddenError, cancelScan, failScan, queueScan } from "@/lib/runs/db";
import { SLUG_PATTERN } from "@/lib/slug";
import { createClient } from "@/lib/supabase/server";

const Input = z.object({ slug: z.string().regex(SLUG_PATTERN), appId: z.uuid() });

// When may the next free audit start? Read as the signed-in person (row security: only their own app answers). null = no date known.
async function nextFreeAuditAt(appId: string): Promise<string | null> {
  try {
    return (await getAppBilling(await createClient(), appId))?.audit.nextFreeAuditAt ?? null;
  } catch (error) {
    console.warn(`[audit] could not read the next audit date: ${error instanceof Error ? error.name : "unknown"}`);
    return null;
  }
}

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
  let failure: "audit_running" | "audit_start_failed" | "unknown" | null = null;
  let blocked: NeedsPlanResult | AuditLimitResult | BillingFailedResult | null = null;
  try {
    // "queued" with its step list (one row per step, from the first second). queue_scan's own default is 4 agents, so pass all of them.
    // queueScan goes through the gated door: the DATABASE refuses (before making a scan) when the plan or the audit limit says no.
    scanId = await queueScan({ orgId: org.id, appId: parsed.data.appId, indexId: index.id, steps: AUDIT_STEPS, agents: [...AREAS] });
  } catch (error) {
    if (error instanceof NeedsPlanError) blocked = needsPlanResult(error);
    else if (error instanceof AuditLimitError) blocked = auditLimitResult(await nextFreeAuditAt(parsed.data.appId));
    else if (error instanceof BillingFailedError) blocked = billingFailedResult(); // already logged where it was made
    else {
      failure = error instanceof AuditAlreadyRunningError ? "audit_running" : "unknown";
      if (failure === "unknown") console.warn(`[audit] could not start: code=${(error as { code?: unknown }).code ?? "unknown"}`);
    }
  }
  // The result the page (and, in Part F, the paywall) reads. This is a form action, so it can only redirect: the result rides in the address.
  if (blocked?.error === "needs_plan") redirect(`${auditPage}?error=needs_plan&need=${blocked.need}`);
  if (blocked?.error === "audit_limit") {
    redirect(`${auditPage}?error=audit_limit${blocked.nextFreeAuditAt ? `&next=${encodeURIComponent(blocked.nextFreeAuditAt)}` : ""}`);
  }
  if (blocked || failure || !scanId) redirect(`${auditPage}?error=${failure ?? "unknown"}`);

  // Sent FIRST, right after the scan exists: nothing below may stop the audit from running. The event id makes a second send of the
  // same scan a no-op. If sending fails the scan would sit "queued" with no workflow, so close it now and tell the person.
  try {
    await inngest.send(auditRequested.create({ orgId: org.id, appId: parsed.data.appId, scanId }, { id: `audit-${scanId}` }));
  } catch (error) {
    console.error(`[audit] could not send the event: ${error instanceof Error ? error.name : "unknown"} scan=${scanId}`);
    await failScan({ orgId: org.id, scanId, error: "We couldn't start the audit. Please try again." }).catch((failError: unknown) =>
      console.error(`[audit] could not close the scan: ${failError instanceof Error ? failError.name : "unknown"} scan=${scanId}`),
    );
    redirect(`${auditPage}?error=audit_start_failed`);
  }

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

// "Stop" (any member of the workspace, not only owners and admins: stopping only saves money). The database is told FIRST, so a late step
// can't write anything. Only then is the workflow told, and if that fails we only log: the database already stopped the scan, and the next
// step of the workflow hears "stop" by itself. A second click, or a second tab, gets "already": nothing was active any more.
export async function stopAudit(slug: string, scanId: string): Promise<StopResult> {
  const parsed = z.object({ slug: z.string().regex(SLUG_PATTERN), scanId: z.uuid() }).safeParse({ slug, scanId });
  if (!parsed.success) notFound();

  const { org, userId } = await requireOrg(parsed.data.slug);

  // The scan must belong to THIS workspace (read as the signed-in person). A scan of another workspace is a plain 404.
  const db = await createClient();
  const scan = await db.from("scans").select("id").eq("id", parsed.data.scanId).eq("org_id", org.id).maybeSingle();
  if (scan.error) {
    console.warn(`[audit] could not check the scan to stop: code=${scan.error.code}`);
    return "error";
  }
  if (!scan.data) notFound();

  let stopped: boolean;
  try {
    stopped = await cancelScan({ orgId: org.id, scanId: parsed.data.scanId, userId });
  } catch (error) {
    if (error instanceof RunForbiddenError) return "forbidden";
    console.warn(`[audit] could not stop: code=${(error as { code?: unknown }).code ?? "unknown"} scan=${parsed.data.scanId}`);
    return "error";
  }
  if (!stopped) return "already";

  try {
    await inngest.send(auditCancelRequested.create({ orgId: org.id, scanId: parsed.data.scanId }, { id: `cancel-${parsed.data.scanId}` }));
  } catch (error) {
    console.warn(`[audit] could not send the stop event: ${error instanceof Error ? error.name : "unknown"} scan=${parsed.data.scanId}`);
  }
  return "stopped";
}
