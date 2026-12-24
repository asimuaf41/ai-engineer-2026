// The safety net (Day 19). Retries can't catch everything: an event that never reached the workflow, or a run that died without a word.
// Every 10 minutes the database fails such scans (no sign of life for 20 minutes, or queued for 10 with no run) and the stuck fixes, so the
// founder never sees an audit that is "running" for ever. It also writes down the Fix Packs that ran out (Day 21). It logs counts only.
import { cron } from "inngest";
import { inngest } from "@/inngest/client";
import { expireEntitlements } from "@/lib/billing/expire";
import { sweepStuckRuns } from "@/lib/runs/db";

export const sweepWorkflow = inngest.createFunction({ id: "sweep-stuck-runs", triggers: cron("TZ=UTC */10 * * * *"), retries: 1 }, async ({ step }) => {
  const swept = await step.run("sweep", () => sweepStuckRuns());
  if (swept.scans > 0 || swept.fixes > 0) console.info(`[sweep] failed ${swept.scans} stuck scan(s) and ${swept.fixes} stuck fix(es)`);
  // Its own step: a retry of one does not run the other again.
  const expired = await step.run("expire-entitlements", () => expireEntitlements());
  console.info(`[sweep] expired ${expired} entitlement(s)`);
  return { ...swept, expired };
});
