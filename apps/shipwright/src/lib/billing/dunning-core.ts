// The two "payment failed" emails for Guardian (Day 21). Pure: the database, the email provider and the step tool come in from outside.
// Email 1 goes out when the subscription becomes past_due, email 2 three days later. Both are checked AT SEND TIME: if the card
// has been fixed (or the plan ended) by then, nothing is sent. Results and logs carry words and counts, never an address.
import { cleanSubject, escapeHtml } from "../digest/render.ts";

export type DunningData = { orgId: string; appId: string; subscriptionId: string; periodEnd: string };
export type DunningEmailStep = 1 | 2;
export type DunningTarget = { appId: string; appName: string; orgName: string; orgSlug: string; status: string; endsAt: string | null; userIds: string[] };
export type DunningClaim = "new" | "retry" | "done" | "stale";
type ClaimKey = { orgId: string; subscriptionId: string; periodEnd: string; step: DunningEmailStep; userId: string };

export type DunningDeps = {
  target(orgId: string, subscriptionId: string): Promise<DunningTarget | null>;
  claim(key: ClaimKey): Promise<DunningClaim>;
  emailOf(userId: string): Promise<string | null>;
  send(message: { to: string; subject: string; html: string; text: string }, idempotencyKey: string): Promise<string>;
  markSent(key: ClaimKey & { providerId: string }): Promise<void>;
  billingUrl(orgSlug: string, appId: string): string;
  log(message: string): void;
};

export type DunningOutcome = { outcome: "sent" | "not_past_due"; sent: number };

export const PAST_DUE_WAIT = "3d";

// pastdue-<subscriptionId>-<periodEnd>. The reminder and each person add to it: one key may only ever carry one email.
export const pastDueKey = (subscriptionId: string, periodEnd: string): string => `pastdue-${subscriptionId}-${Math.floor(new Date(periodEnd).getTime() / 1000)}`;

export function renderDunning(input: { step: DunningEmailStep; appName: string; orgName: string; billingUrl: string }) {
  const reminder = input.step === 2;
  const subject = cleanSubject(reminder ? `Reminder: Guardian still needs a working card (${input.appName})` : `Your Guardian payment failed (${input.appName})`);
  const lines = [
    reminder
      ? `The payment for Guardian on ${input.appName} (${input.orgName}) still hasn't gone through.`
      : `We couldn't take the payment for Guardian on ${input.appName} (${input.orgName}).`,
    "Fixes stay on while Stripe retries. To keep Guardian, check your card: open the billing page and press Manage billing.",
  ];
  const html =
    lines.map((line) => `<p>${escapeHtml(line)}</p>`).join("") +
    `<p><a href="${escapeHtml(input.billingUrl)}" style="display:inline-block;padding:10px 16px;background:#18181b;color:#ffffff;border-radius:6px;text-decoration:none">Open billing</a></p>`;
  return { subject, html, text: `${lines.join("\n\n")}\n\nOpen billing: ${input.billingUrl}\n` };
}

const isRetryable = (error: unknown): boolean => !(typeof error === "object" && error !== null && "retry" in error && error.retry === false);

// One step: every owner and admin, once each. Safe to run again: the claim says "done" for whoever already got it.
export async function sendDunningWith(deps: DunningDeps, data: DunningData, step: DunningEmailStep): Promise<DunningOutcome> {
  const target = await deps.target(data.orgId, data.subscriptionId);
  const samePeriod = Boolean(target?.endsAt) && new Date(target!.endsAt!).getTime() === new Date(data.periodEnd).getTime();
  if (!target || target.status !== "past_due" || !samePeriod) return { outcome: "not_past_due", sent: 0 };

  const email = renderDunning({ step, appName: target.appName, orgName: target.orgName, billingUrl: deps.billingUrl(target.orgSlug, target.appId) });
  let sent = 0;
  for (const userId of target.userIds) {
    const key: ClaimKey = { orgId: data.orgId, subscriptionId: data.subscriptionId, periodEnd: data.periodEnd, step, userId };
    const claim = await deps.claim(key);
    if (claim === "stale") deps.log(`[dunning] a half-finished email is too old to send again (step ${step}); check by hand`);
    if (claim === "done" || claim === "stale") continue;
    const to = await deps.emailOf(userId);
    if (!to) continue;
    try {
      const providerId = await deps.send({ to, ...email }, `${pastDueKey(data.subscriptionId, data.periodEnd)}${step === 2 ? "-2" : ""}-${userId}`);
      await deps.markSent({ ...key, providerId });
      sent += 1;
    } catch (error) {
      // Rate limits and outages are thrown so the step is retried. A refused address is not: the others still get theirs.
      if (isRetryable(error)) throw error;
      deps.log(`[dunning] the provider refused one email (step ${step})`);
    }
  }
  return { outcome: "sent", sent };
}

// The two things we need from Inngest, so the workflow is tested without it.
export type DunningStep = {
  run<T>(id: string, work: () => Promise<T>): Promise<T>;
  sleep(id: string, time: string): Promise<void>;
};

// Step ids are for ever (workflows.md rule 9).
export async function runDunningWith(deps: DunningDeps, step: DunningStep, data: DunningData) {
  const first = await step.run("send-1", () => sendDunningWith(deps, data, 1));
  // Already fine again (or gone): there is nothing to remind about.
  if (first.outcome === "not_past_due") return { first, second: null };
  await step.sleep("wait-3-days", PAST_DUE_WAIT);
  const second = await step.run("send-2", () => sendDunningWith(deps, data, 2));
  return { first, second };
}
