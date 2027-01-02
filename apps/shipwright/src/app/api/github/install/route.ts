// Step 1 of connecting GitHub: send an owner or admin to GitHub.
//   /api/github/install?org=<workspace address>&app=<app id>   (app is optional: the page to come back to)
// We first ask GitHub "who are you?" (the authorize page, instant when they already allowed the app). The callback then looks for an
// installation of our app that this person already has: if there is one it is connected right away, because GitHub's settings page
// for an app that is already installed has no way back to us. Only when there is none do they go on to GitHub's install page.
// We remember WHO started this (a signed, one-use cookie) so that when GitHub sends the person back, we can tell the
// link really came from this browser and not from someone else's crafted address.
import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { z } from "zod";
import { getGitHubConfig } from "@/lib/env.server";
import { githubAuthorizeUrl } from "@/lib/github/links";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { createState } from "@/lib/oauth-state";
import { SLUG_PATTERN } from "@/lib/slug";

export async function GET(request: NextRequest) {
  const slug = request.nextUrl.searchParams.get("org") ?? "";
  if (!SLUG_PATTERN.test(slug)) redirect("/onboarding");

  const config = getGitHubConfig();
  if (!config) redirect(`/o/${slug}/connect?error=github_not_configured`);

  // Only an owner or an admin of this workspace. Anyone else gets a plain 404.
  const { org } = await requireOrg(slug, ADMIN_ROLES);
  const app = z.guid().safeParse(request.nextUrl.searchParams.get("app"));

  const state = await createState({ orgId: org.id, provider: "github", extra: { slug: org.slug, ...(app.success ? { app: app.data } : {}) } });
  // The host is fixed (github.com) and the client id was checked, so this can never be sent somewhere else.
  const url = githubAuthorizeUrl(config.GITHUB_APP_CLIENT_ID, state);
  if (!url) redirect(`/o/${slug}/connect?error=github_not_configured`);
  redirect(url);
}
