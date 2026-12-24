// The weekly email digest (Day 20 level-up). Monday 08:00 UTC, each org's owners get one email about their apps.
//
// "Never two emails" has three layers, so any one of them can fail without a duplicate:
//   1. the fan-out event id digest-<orgId>-<isoWeek> (Inngest drops a repeat for 24 h),
//   2. the database claim row (org, owner, week): 'done' = already sent, skip,
//   3. the provider's idempotency key digest-<orgId>-<isoWeek>-<userId> (a retry after a half-finished send goes out once).
// Steps return ids, counts and one-word outcomes only: never an address or report data (they are stored and replayed).
// Logs live inside steps too: code outside a step runs again on every replay, and a log there would repeat.
import { isDigestConfigured, listDigestOrgs, listRecipients, sendDigest, type SendOutcome } from "@/lib/digest/send";
import { isoWeek } from "@/lib/digest/iso-week";
import { EmailSendError } from "@/lib/email/resend";
import { inngest } from "@/inngest/client";
import { digestOrgRequested } from "@/inngest/events";
import { cron, RetryAfterError } from "inngest";

export const digestWeeklyWorkflow = inngest.createFunction(
  { id: "digest-weekly", triggers: cron("TZ=UTC 0 8 * * 1"), retries: 1 },
  async ({ step }) => {
    // Read the clock inside a step: a replay gets the saved week, so a run that crosses midnight Sunday can't change weeks half way.
    const week = await step.run("week", () => isoWeek(new Date()));
    const orgIds = await step.run("list-orgs", async () => {
      // Not configured = no email for anyone. Say it once, loudly, instead of one quiet "not configured" per owner.
      if (!isDigestConfigured()) {
        console.error(`[digest] NOT CONFIGURED: no digest is sent for week ${week} (set DIGEST_SECRET, and RESEND_API_KEY in production)`);
        return [];
      }
      const ids = await listDigestOrgs();
      console.info(`[digest] week ${week}: ${ids.length} org(s) queued`);
      return ids;
    });
    if (orgIds.length > 0) {
      await step.sendEvent(
        "fan-out",
        orgIds.map((orgId) => digestOrgRequested.create({ orgId, isoWeek: week }, { id: `digest-${orgId}-${week}` })),
      );
    }
    return { week, orgs: orgIds.length };
  },
);

type StepOutcome = SendOutcome | "refused";

export const digestOrgWorkflow = inngest.createFunction(
  { id: "digest-org", triggers: digestOrgRequested, retries: 3, concurrency: [{ limit: 5 }] },
  async ({ event, step }) => {
    const { orgId, isoWeek: week } = event.data;
    const userIds = await step.run("list-recipients", () => listRecipients(orgId));

    const outcomes: StepOutcome[] = [];
    // One step per owner: a retry repeats only the owner whose send failed, never the ones already done.
    for (const userId of userIds) {
      const outcome = await step.run(`send-${userId}`, async (): Promise<StepOutcome> => {
        try {
          return await sendDigest({ orgId, userId, isoWeek: week, now: new Date() });
        } catch (error) {
          // A refusal that retrying can't fix (bad sender, bad address): report it and go on with the other owners.
          // Rate limits, provider outages and database errors are thrown, and Inngest retries this step.
          if (error instanceof EmailSendError && !error.retry) {
            console.warn(`[digest] provider refused one email (status ${error.statusCode ?? "unknown"}) for week ${week}`);
            return "refused";
          }
          // Too many emails at once: wait a minute before the retry (rule 16), instead of hitting the limit again at once.
          if (error instanceof EmailSendError && error.statusCode === 429) throw new RetryAfterError("Email rate limit", "60s");
          throw error;
        }
      });
      outcomes.push(outcome);
    }

    // The summary is logged inside a step, so a replay does not print it again.
    return await step.run("summary", () => {
      const count = (kind: StepOutcome) => outcomes.filter((outcome) => outcome === kind).length;
      const summary = {
        recipients: userIds.length,
        sent: count("sent") + count("logged"),
        skipped: count("already_sent"),
        stale: count("stale"),
        nothingToReport: count("nothing_to_report"),
        refused: count("refused") + count("no_email"),
        notConfigured: count("not_configured"),
      };
      const log = summary.stale > 0 ? console.warn : console.info;
      log(
        `[digest] week ${week}: ${summary.sent} sent, ${summary.skipped} already sent, ${summary.stale} stale (not re-sent, check by hand), ` +
          `${summary.nothingToReport} with nothing to report, ${summary.refused} refused, ${summary.notConfigured} not configured`,
      );
      return summary;
    });
  },
);
