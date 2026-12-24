// The events of the audit workflow (Day 19). Zod checks the data when an event is created, so a wrong shape fails where it is sent.
// Ids only: never code, never findings.
import { eventType } from "inngest";
import { z } from "zod";

export const auditRequestedSchema = z.object({ orgId: z.uuid(), appId: z.uuid(), scanId: z.uuid() });
export const auditCancelRequestedSchema = z.object({ orgId: z.uuid(), scanId: z.uuid() });

// "Run audit" was pressed and the scan is queued (queue_scan).
export const auditRequested = eventType("audit/requested", { schema: auditRequestedSchema });
// A member pressed "Stop". The database already canceled the scan; this tells a running workflow to stop at its next step.
export const auditCancelRequested = eventType("audit/cancel.requested", { schema: auditCancelRequestedSchema });

// Fixes (Day 19, part 4). Ids only: never code, never a diff.
export const fixEventSchema = z.object({ orgId: z.uuid(), appId: z.uuid(), fixId: z.uuid() });
// A fix was started (start_fix made the row, status "generating"): make the patch.
export const fixRequested = eventType("fix/requested", { schema: fixEventSchema });
// A person approved the exact diff (approve_fix): open the pull request.
export const fixApproved = eventType("fix/approved", { schema: fixEventSchema });

// Weekly digest (Day 20 level-up). One event per org per ISO week, sent by the Monday cron with the fixed id digest-<orgId>-<isoWeek>.
export const digestOrgSchema = z.object({ orgId: z.uuid(), isoWeek: z.string().regex(/^[0-9]{4}-W[0-9]{2}$/) });
export const digestOrgRequested = eventType("digest/org.requested", { schema: digestOrgSchema });

// Billing (Day 21). A Guardian renewal failed. Ids and the period only. The event id is pastdue-<subscriptionId>-<periodEnd>.
export const pastDueSchema = z.object({ orgId: z.uuid(), appId: z.uuid(), subscriptionId: z.string().min(3), periodEnd: z.iso.datetime() });
export const guardianPastDue = eventType("billing/guardian.past_due", { schema: pastDueSchema });
