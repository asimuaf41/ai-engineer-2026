// Step 2: GitHub sends the person back here. Two kinds of return:
//   A. after "who are you?":  /api/github/callback?code=...&state=...   (no installation_id)
//      We look for an installation of our app that the person already has. One: connect it. None (or several): send them on to
//      GitHub's install page with a fresh state.
//   B. after they installed or updated the app:  /api/github/callback?code=...&installation_id=...&setup_action=install&state=...
// Anyone can open this address with made-up values, so NOTHING in it is believed until it is checked:
//   1. the signed state cookie proves this browser started this flow, for this workspace, minutes ago (checked FIRST,
//      before we ask GitHub or the database anything);
//   2. the one-time code is swapped for a short-lived user token, used once and thrown away;
//   3. GitHub must confirm the person can really see that installation (installation_id in an address can be edited);
//   4. only then do we check they are still an owner or admin, and save the link.
// The user token is never stored and never logged.
import { notFound, redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { saveConnection } from "@/lib/connections";
import { isConnectErrorCode, type ConnectErrorCode } from "@/lib/connect/errors";
import { describeForLog, explainGitHubError } from "@/lib/github/errors";
import { exchangeCodeForUserToken, findOurInstallations, revokeUserToken, userCanSeeInstallation, type FoundInstallation } from "@/lib/github/app";
import { chooseInstallation, classifyReturn } from "@/lib/github/flow";
import { githubInstallUrl } from "@/lib/github/links";
import { createState, readState } from "@/lib/oauth-state";
import { getGitHubConfig } from "@/lib/env.server";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";

const Query = z.object({
  code: z.string().regex(/^[A-Za-z0-9_-]{10,100}$/).optional(),
  installation_id: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER).optional(),
  // install = a new install; update = permissions or repositories changed; request = a member asked an owner to approve.
  setup_action: z.enum(["install", "update", "request"]).optional(),
  state: z.string().min(20).max(100),
});

// Send the person back to the connect page with one of OUR error codes (never anything from the address).
// The app the person was setting up, from the signed state (checked again: only an id may go into the address).
const appQuery = (app: string | undefined): string => (z.guid().safeParse(app).success ? `app=${app}&` : "");

function back(code: ConnectErrorCode, slug: string | undefined, app?: string): never {
  redirect(slug ? `/o/${slug}/connect?${appQuery(app)}error=${code}` : `/onboarding?error=${code}`);
}

// Return A. The token is thrown away as soon as we have the list.
async function afterAuthorize(code: string, slug: string, orgId: string, app: string | undefined): Promise<never> {
  let installations: FoundInstallation[] = [];
  let problem: ConnectErrorCode | null = null;
  let userToken: string | null = null;
  try {
    userToken = await exchangeCodeForUserToken(code);
    installations = await findOurInstallations(userToken);
  } catch (error) {
    const info = explainGitHubError(error);
    console.warn(`[github] callback failed: ${describeForLog(info, {})}`);
    problem = info.kind === "rate_limit" ? "rate_limited" : "github_failed";
  } finally {
    if (userToken) await revokeUserToken(userToken);
  }
  if (problem) back(problem, slug, app);

  // Still an owner or admin of the workspace the flow was started for? (Roles can change within the 10 minutes.)
  const { org, userId } = await requireOrg(slug, ADMIN_ROLES);
  if (org.id !== orgId) notFound();

  const choice = chooseInstallation(installations);
  if (choice.kind === "connect") {
    // The id comes from the person's OWN list on GitHub (the installations they can see, which can include an organization they
    // belong to), the same trust as the check in return B.
    await saveConnection({ orgId: org.id, provider: "github_app", externalId: String(choice.id), actorId: userId });
    await recordAudit({ orgId: org.id, actorId: userId, action: "connection.github.created", metadata: { installation_id: choice.id, setup_action: "existing" } });
    redirect(`/o/${slug}/connect?${appQuery(app)}step=repo`);
  }

  // Not installed yet (or several accounts: GitHub's own account chooser decides). The first state is used up: make a new one.
  const config = getGitHubConfig();
  const next = config ? githubInstallUrl(config.GITHUB_APP_SLUG, await createState({ orgId: org.id, provider: "github", extra: { slug: org.slug, ...(app ? { app } : {}) } })) : null;
  if (!next) back("github_not_configured", slug, app);
  redirect(next);
}

export async function GET(request: NextRequest) {
  const raw = Object.fromEntries(request.nextUrl.searchParams);

  // 1. The state, before anything else. (readState always uses up the cookie, so a replay finds nothing.)
  const state = await readState("github", typeof raw.state === "string" ? raw.state : null);
  if (!state.ok) back("github_state", state.slug);
  const slug = state.extra.slug;
  if (!slug) back("github_state", undefined);
  const app = state.extra.app;

  // They pressed "Cancel" on GitHub's authorize page.
  if (raw.error === "access_denied") back("access_denied", slug, app);

  const parsed = Query.safeParse(raw);
  if (!parsed.success) back("github_failed", slug, app);
  const { code, installation_id: installationId, setup_action: setupAction } = parsed.data;

  const kind = classifyReturn({ code, installationId, setupAction });
  // A member asked their GitHub org owner to approve the app. Nothing to connect yet: show the "waiting" message.
  if (kind === "request") redirect(`/o/${slug}/connect?${appQuery(app)}status=github_pending`);
  // Return A: they only proved who they are. Look for an installation they already have.
  if (kind === "authorized" && code) return afterAuthorize(code, slug, state.orgId, app);
  if (kind !== "installed" || !code || !installationId) back("github_failed", slug, app);

  // 2 and 3. Swap the code, check the installation is really theirs, and always throw the token away.
  let problem: ConnectErrorCode | null = null;
  let userToken: string | null = null;
  try {
    userToken = await exchangeCodeForUserToken(code);
    if (!(await userCanSeeInstallation(userToken, installationId))) problem = "github_not_yours";
  } catch (error) {
    const info = explainGitHubError(error);
    console.warn(`[github] callback failed: ${describeForLog(info, { installation: installationId })}`);
    problem = info.kind === "rate_limit" ? "rate_limited" : "github_failed";
  } finally {
    if (userToken) await revokeUserToken(userToken);
  }
  if (problem && isConnectErrorCode(problem)) back(problem, slug, app);

  // 4. Still an owner or admin of the workspace the flow was started for? (Roles can change within the 10 minutes.)
  const { org, userId } = await requireOrg(slug, ADMIN_ROLES);
  if (org.id !== state.orgId) notFound();

  await saveConnection({ orgId: org.id, provider: "github_app", externalId: String(installationId), actorId: userId });
  await recordAudit({
    orgId: org.id,
    actorId: userId,
    action: "connection.github.created",
    metadata: { installation_id: installationId, setup_action: setupAction ?? null },
  });

  redirect(`/o/${slug}/connect?${appQuery(app)}step=repo`);
}
