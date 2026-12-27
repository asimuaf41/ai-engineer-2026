// "This Guardian's payment failed": the one place that sends the event (the webhook and the daily check both use it).
import "server-only";
import { inngest } from "@/inngest/client";
import { guardianPastDue } from "@/inngest/events";
import { type DunningData, pastDueKey } from "@/lib/billing/dunning-core";

// The same id again (Stripe retries, or a second "updated" while past_due) is dropped by Inngest.
export async function notifyPastDue(data: DunningData): Promise<void> {
  await inngest.send(guardianPastDue.create(data, { id: pastDueKey(data.subscriptionId, data.periodEnd) }));
}
