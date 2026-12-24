// "Your Guardian payment failed" (Day 21): email now, one reminder 3 days later if it is still past_due. The logic and the step ids
// are in lib/billing/dunning-core.ts; the webhook sends the event.
import { RetryAfterError } from "inngest";
import { inngest } from "@/inngest/client";
import { guardianPastDue } from "@/inngest/events";
import { dunningDeps, isDunningConfigured } from "@/lib/billing/dunning";
import { runDunningWith } from "@/lib/billing/dunning-core";
import { EmailSendError } from "@/lib/email/resend";

export const dunningWorkflow = inngest.createFunction(
  // One run at a time per subscription. A sleeping run does not hold the slot.
  { id: "dunning-past-due", triggers: guardianPastDue, retries: 3, concurrency: [{ limit: 1, key: "event.data.subscriptionId" }] },
  async ({ event, step }) => {
    if (!isDunningConfigured()) {
      await step.run("not-configured", () => console.error("[dunning] NOT CONFIGURED: no payment email is sent (set RESEND_API_KEY and DIGEST_FROM)"));
      return { configured: false };
    }
    return runDunningWith(
      dunningDeps,
      {
        run: (id, work) =>
          step.run(id, async () => {
            try {
              return await work();
            } catch (error) {
              if (error instanceof EmailSendError && error.statusCode === 429) throw new RetryAfterError("Email rate limit", "60s");
              throw error;
            }
          }) as ReturnType<typeof work>,
        sleep: (id, time) => step.sleep(id, time),
      },
      event.data,
    );
  },
);
