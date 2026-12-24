// Sends the weekly digest (Day 20 level-up). Server only, called from the Inngest workflow (inngest/functions/digest.ts).
//
// Why the ADMIN client is OK here, and only here: a cron has no signed-in user, so there is no user client to read the report with.
// This is the ONE place in the app that reads founder reports as the server. What keeps it safe:
//   1. collectInputs() reads only apps whose row says org_id = this org (unit-tested),
//   2. the email goes only to that org's OWNERS (server.digest_recipients / server.claim_digest check the role in the database),
//   3. every server.* function takes the org id and checks it.
// Logs carry counts and codes only: never an email address, a report value or a token.
import "server-only";
import { SCORE_BAND_LABEL, scoreBand } from "@repo/ai/shared";
import { Resend } from "resend";
import { env, isProduction } from "@/env";
import { getReport } from "@/lib/report/get-report";
import { SITE } from "@/lib/site";
import { createAdminClient } from "@/lib/supabase/admin";
import { collectInputs } from "./collect";
import { buildDigest } from "./digest-core";
import { renderDigest } from "./render";
import { signUnsubscribe } from "./unsubscribe-token";

// Resend's shared test sender: works without a verified domain, but only delivers to the Resend account's own address.
const TEST_SENDER = "Shipwright <onboarding@resend.dev>";

export class DigestDbError extends Error {
  constructor(operation: string, code: string | undefined) {
    super(`Digest ${operation} failed (code ${code ?? "unknown"})`);
    this.name = "DigestDbError";
  }
}

// The email provider said no. `retry` = worth another try (rate limit or their server); otherwise retrying can't help.
export class DigestSendError extends Error {
  statusCode: number | null;
  retry: boolean;

  constructor(statusCode: number | null) {
    super(`The email provider refused the digest (status ${statusCode ?? "unknown"})`);
    this.name = "DigestSendError";
    this.statusCode = statusCode;
    this.retry = statusCode === null || statusCode === 429 || statusCode >= 500;
  }
}

const server = () => createAdminClient().schema("server");

export async function listDigestOrgs(): Promise<string[]> {
  const { data, error } = await server().rpc("digest_orgs");
  if (error) throw new DigestDbError("list orgs", error.code);
  return data ?? [];
}

export async function listRecipients(orgId: string): Promise<string[]> {
  const { data, error } = await server().rpc("digest_recipients", { p_org_id: orgId });
  if (error) throw new DigestDbError("list recipients", error.code);
  return data ?? [];
}

export type SendOutcome = "sent" | "logged" | "already_sent" | "stale" | "nothing_to_report" | "no_email" | "not_configured";

// Can this deployment send digests at all? No secret = no unsubscribe link we can honour. In production, no Resend key = nothing to
// send with (we never "pretend" there). The cron checks this first, so a misconfigured production says so loudly once a week.
export const isDigestConfigured = (): boolean => Boolean(env.DIGEST_SECRET) && (!isProduction() || Boolean(env.RESEND_API_KEY));

const appHref = (slug: string, appId: string) => `${SITE.url}/o/${encodeURIComponent(slug)}/apps/${encodeURIComponent(appId)}`;

// One owner's digest for one week. Safe to run twice: the claim row (and the provider's idempotency key) make it one email.
export async function sendDigest({ orgId, userId, isoWeek, now }: { orgId: string; userId: string; isoWeek: string; now: Date }): Promise<SendOutcome> {
  if (!isDigestConfigured() || !env.DIGEST_SECRET) return "not_configured";

  const admin = createAdminClient();
  const { data: org, error: orgError } = await admin.from("orgs").select("name, slug").eq("id", orgId).maybeSingle();
  if (orgError) throw new DigestDbError("read org", orgError.code);
  if (!org) return "nothing_to_report";

  const inputs = await collectInputs(orgId, {
    listApps: async (id) => {
      const { data, error } = await admin.from("apps").select("id, org_id, name").eq("org_id", id).order("created_at", { ascending: true });
      if (error) throw new DigestDbError("list apps", error.code);
      return (data ?? []).map((row) => ({ id: row.id, orgId: row.org_id, name: row.name }));
    },
    readReport: (appId) => getReport(admin, appId),
    appHref: (appId) => appHref(org.slug, appId),
  });
  const digest = buildDigest(inputs, now, (score) => SCORE_BAND_LABEL[scoreBand(score)]);
  if (!digest) return "nothing_to_report";

  const { data: claim, error: claimError } = await server().rpc("claim_digest", { p_org_id: orgId, p_user_id: userId, p_week: isoWeek });
  if (claimError) throw new DigestDbError("claim", claimError.code);
  if (claim === "done") return "already_sent";
  // Half-finished 20+ hours ago: the provider may have sent it and has forgotten the idempotency key by now. Never risk a second email.
  if (claim === "stale") return "stale";

  const { data: user, error: userError } = await admin.auth.admin.getUserById(userId);
  if (userError) throw new DigestDbError("read user", userError.code);
  const to = user.user?.email;
  if (!to) return "no_email";

  const token = signUnsubscribe(orgId, userId, env.DIGEST_SECRET);
  const email = renderDigest({
    digest,
    orgName: org.name,
    orgHref: `${SITE.url}/o/${encodeURIComponent(org.slug)}`,
    unsubscribeUrl: `${SITE.url}/digest/unsubscribe?t=${encodeURIComponent(token)}`,
  });

  let providerId = "log-only";
  if (env.RESEND_API_KEY) {
    const { data, error } = await new Resend(env.RESEND_API_KEY).emails.send(
      {
        from: env.DIGEST_FROM ?? TEST_SENDER,
        to,
        subject: email.subject,
        html: email.html,
        text: email.text,
        headers: {
          // Mail apps show their own "Unsubscribe" button and POST here (RFC 8058 one-click).
          "List-Unsubscribe": `<${SITE.url}/api/digest/unsubscribe?t=${encodeURIComponent(token)}>`,
          "List-Unsubscribe-Post": "List-Unsubscribe=One-Click",
        },
      },
      // The same key on a retry = Resend sends it once (24 h). After that, the claim row says "sent".
      { idempotencyKey: `digest-${orgId}-${isoWeek}-${userId}` },
    );
    if (error?.name === "invalid_idempotent_request") {
      // The same key with a different body: the first try already went out (the report changed between tries). It counts as sent.
      providerId = "sent-on-earlier-try";
    } else if (error?.name === "concurrent_idempotent_requests") {
      // The first try with this key is still running at the provider: retry later, it decides.
      throw new DigestSendError(429);
    } else if (error || !data) {
      throw new DigestSendError(error && "statusCode" in error && typeof error.statusCode === "number" ? error.statusCode : null);
    } else {
      providerId = data.id;
    }
  } else {
    // Development without a key: the whole flow runs, nothing is sent. Counts only, never the address or the content.
    console.info(`[digest] log-only: 1 email of ${email.text.length} characters for week ${isoWeek}`);
  }

  const { error: markError } = await server().rpc("mark_digest_sent", { p_org_id: orgId, p_user_id: userId, p_week: isoWeek, p_provider_id: providerId });
  if (markError) throw new DigestDbError("mark sent", markError.code);
  return env.RESEND_API_KEY ? "sent" : "logged";
}

// The org's name for the unsubscribe page ("Stop weekly emails for Acme?"). Called only after the link's signature was checked.
export async function digestOrgName(orgId: string): Promise<string | null> {
  const { data, error } = await createAdminClient().from("orgs").select("name").eq("id", orgId).maybeSingle();
  if (error) throw new DigestDbError("read org", error.code);
  return data?.name ?? null;
}

// The one-click unsubscribe (page form and the mail app's POST). false = not a member of that org (a forged or stale pair).
export async function optOutOfDigest(orgId: string, userId: string): Promise<boolean> {
  const { data, error } = await server().rpc("opt_out_digest", { p_org_id: orgId, p_user_id: userId });
  if (error) throw new DigestDbError("opt out", error.code);
  return data === true;
}
