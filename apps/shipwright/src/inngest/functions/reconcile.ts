// Once a day: correct any Guardian whose webhook never arrived (lib/billing/reconcile-core.ts). It logs counts only.
import { cron } from "inngest";
import { inngest } from "@/inngest/client";
import { reconcileGuardians } from "@/lib/billing/reconcile";

export const reconcileWorkflow = inngest.createFunction({ id: "reconcile-guardian", triggers: cron("TZ=UTC 15 6 * * *"), retries: 2 }, async ({ step }) => {
  const result = await step.run("reconcile", () => reconcileGuardians());
  if (result.checked > 0) console.warn(`[billing] reconcile: checked ${result.checked}, corrected ${result.applied}, not corrected ${result.failed}`);
  return result;
});
