// The real deps of the "payment failed" emails. The admin client is used because a workflow has no signed-in user; every server.*
// function takes the org id and checks it, and only that org's owners and admins are emailed.
import "server-only";
import { z } from "zod";
import { env, isProduction } from "@/env";
import type { DunningDeps } from "@/lib/billing/dunning-core";
import { sendEmail, TEST_SENDER } from "@/lib/email/resend";
import { SITE } from "@/lib/site";
import { createAdminClient } from "@/lib/supabase/admin";

const Target = z.object({
  appId: z.string(),
  appName: z.string(),
  orgName: z.string(),
  orgSlug: z.string(),
  status: z.string(),
  endsAt: z.string().nullable(),
  userIds: z.array(z.string()),
});
const Claim = z.enum(["new", "retry", "done", "stale"]);

export class DunningDbError extends Error {
  constructor(operation: string, code: string | undefined) {
    super(`Dunning ${operation} failed (code ${code ?? "unknown"})`);
    this.name = "DunningDbError";
  }
}

const server = () => createAdminClient().schema("server");

// Development runs log-only without a key. Production needs the key AND our own sender: Resend's test sender only delivers to the
// Resend account's own address, so customers would get nothing.
export const isDunningConfigured = (): boolean => !isProduction() || Boolean(env.RESEND_API_KEY && env.DIGEST_FROM);

export const dunningDeps: DunningDeps = {
  async target(orgId, subscriptionId) {
    const { data, error } = await server().rpc("dunning_target", { p_org_id: orgId, p_subscription_ref: subscriptionId });
    if (error) throw new DunningDbError("read", error.code);
    return data === null ? null : Target.parse(data);
  },
  async claim({ orgId, subscriptionId, periodEnd, step, userId }) {
    const { data, error } = await server().rpc("claim_dunning", { p_org_id: orgId, p_subscription_ref: subscriptionId, p_period_end: periodEnd, p_step: step, p_user_id: userId });
    if (error) throw new DunningDbError("claim", error.code);
    return Claim.parse(data);
  },
  async emailOf(userId) {
    const { data, error } = await createAdminClient().auth.admin.getUserById(userId);
    if (error) throw new DunningDbError("read user", error.code);
    return data.user?.email ?? null;
  },
  async send(message, idempotencyKey) {
    if (!env.RESEND_API_KEY) {
      console.info(`[dunning] log-only: 1 email of ${message.text.length} characters`);
      return "log-only";
    }
    return sendEmail(env.RESEND_API_KEY, { from: env.DIGEST_FROM ?? TEST_SENDER, ...message }, idempotencyKey);
  },
  async markSent({ orgId, subscriptionId, periodEnd, step, userId, providerId }) {
    const { error } = await server().rpc("mark_dunning_sent", { p_org_id: orgId, p_subscription_ref: subscriptionId, p_period_end: periodEnd, p_step: step, p_user_id: userId, p_provider_id: providerId });
    if (error) throw new DunningDbError("mark sent", error.code);
  },
  billingUrl: (slug, appId) => `${SITE.url.replace(/\/$/, "")}/o/${encodeURIComponent(slug)}/apps/${encodeURIComponent(appId)}/billing`,
  log: (message) => console.warn(message),
};
