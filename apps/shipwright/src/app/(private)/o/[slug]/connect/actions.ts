"use server";

// What the buttons on the connect page do. Server Actions are public endpoints: anyone can call them with anything, and the
// hidden form fields are just input. So every action:
//   - checks the person is an OWNER or ADMIN of that workspace (the page hiding a button is not security);
//   - validates its fields with zod;
//   - never trusts a value it can look up itself (the repository, the project and the organization are checked again
//     against GitHub and Supabase, and an app id from the form must belong to this workspace).
// Failures go back to the page with one of our error codes. Nothing here logs a token or a name.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { revokeConnection } from "@/lib/connections";
import { findConnection } from "@/lib/connect/load";
import { listInstallationRepos, type InstallationRepo } from "@/lib/github/app";
import { describeForLog, explainGitHubError } from "@/lib/github/errors";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { SLUG_PATTERN } from "@/lib/slug";
import { STALE_AFTER_MS } from "@/lib/code-index/index-plan";
import { startIndex } from "../apps/[appId]/actions";
import { createClient } from "@/lib/supabase/server";
import { listSupabaseProjects } from "@/lib/supabase-mgmt/client";
import { MgmtApiError, NeedsReconnectError } from "@/lib/supabase-mgmt/errors";
import type { SupabaseProject } from "@/lib/supabase-mgmt/api";

const Slug = z.string().regex(SLUG_PATTERN);
const REPO = /^[A-Za-z0-9_.-]{1,100}\/[A-Za-z0-9_.-]{1,100}$/;

const text = (formData: FormData, name: string): string => {
  const value = formData.get(name);
  return typeof value === "string" ? value : "";
};

// ---------------------------------------------------------------------------------------------------------------------

export async function chooseRepoAction(formData: FormData): Promise<void> {
  const parsed = z.object({ slug: Slug, fullName: z.string().regex(REPO) }).safeParse({ slug: text(formData, "slug"), fullName: text(formData, "fullName") });
  const slugOnly = Slug.safeParse(text(formData, "slug"));
  if (!parsed.success) redirect(slugOnly.success ? `/o/${slugOnly.data}/connect?error=unknown` : "/onboarding");

  const { org, userId } = await requireOrg(parsed.data.slug, ADMIN_ROLES);
  const page = `/o/${org.slug}/connect`;
  const db = await createClient();

  const gh = await findConnection(db, org.id, "github_app");
  if (!gh) redirect(`${page}?error=needs_reconnect`);

  // The repository must be one the installation can really reach. The form is not trusted.
  const installationId = Number(gh.external_id);
  if (!Number.isSafeInteger(installationId)) redirect(`${page}?error=needs_reconnect`);
  let repos: InstallationRepo[] | null = null;
  let failure: string | null = null;
  try {
    repos = await listInstallationRepos(installationId);
  } catch (error) {
    const info = explainGitHubError(error);
    console.warn(`[connect] choose repo: ${describeForLog(info)}`);
    failure = info.kind === "auth" || info.kind === "not_found" ? "needs_reconnect" : info.kind === "rate_limit" ? "rate_limited" : "unknown";
  }
  if (failure) redirect(`${page}?error=${failure}`);
  const repo = repos?.find((candidate) => candidate.fullName === parsed.data.fullName);
  if (!repo) redirect(`${page}?error=unknown`);

  // Choosing a repository only ever ADDS an app. One that is already an app goes to that app, which is left as it is.
  const findApp = async () => (await db.from("apps").select("id").eq("org_id", org.id).eq("repo_full_name", repo.fullName).maybeSingle()).data?.id;
  const existingId = await findApp();
  if (existingId) redirect(`${page}?app=${existingId}`);

  const name = repo.fullName.split("/")[1] ?? repo.fullName;
  // Insert first, then look it up: the database refuses to read a row back in the same statement.
  const { error } = await db.from("apps").insert({ org_id: org.id, name, repo_full_name: repo.fullName, default_branch: repo.defaultBranch });
  // 23505 = added a moment ago (a second click or tab): the database's "once per workspace" rule.
  if (error && error.code !== "23505") {
    console.warn(`[connect] could not create the app: code=${error.code}`);
    redirect(`${page}?error=unknown`);
  }
  const appId = await findApp();
  if (!appId) redirect(`${page}?error=unknown`);
  if (!error) await recordAudit({ orgId: org.id, actorId: userId, action: "app.created", metadata: { app_id: appId, repo: repo.fullName } });

  revalidatePath(`/o/${org.slug}`, "layout");
  redirect(`${page}?app=${appId}`);
}

// ---------------------------------------------------------------------------------------------------------------------

export async function chooseProjectAction(formData: FormData): Promise<void> {
  const parsed = z
    .object({ slug: Slug, appId: z.guid(), ref: z.string().regex(/^[a-z]{20}$/) })
    .safeParse({ slug: text(formData, "slug"), appId: text(formData, "appId"), ref: text(formData, "ref") });
  const slugOnly = Slug.safeParse(text(formData, "slug"));
  if (!parsed.success) redirect(slugOnly.success ? `/o/${slugOnly.data}/connect?error=unknown` : "/onboarding");

  const { org, userId } = await requireOrg(parsed.data.slug, ADMIN_ROLES);
  const page = `/o/${org.slug}/connect`;
  const db = await createClient();

  // The app id comes from the form, so it must be one of THIS workspace's apps.
  const app = await db.from("apps").select("id").eq("id", parsed.data.appId).eq("org_id", org.id).maybeSingle();
  if (!app.data) redirect(`${page}?error=unknown`);
  const appId = app.data.id;
  const appPage = `${page}?app=${appId}`;
  const sb = await findConnection(db, org.id, "supabase_oauth");
  if (!sb) redirect(`${appPage}&error=needs_reconnect`);

  let projects: SupabaseProject[] | null = null;
  let failure: string | null = null;
  try {
    projects = await listSupabaseProjects({ id: sb.id, orgId: org.id, externalId: sb.external_id });
  } catch (error) {
    failure = error instanceof NeedsReconnectError ? "needs_reconnect" : error instanceof MgmtApiError && error.status === 429 ? "rate_limited" : "unknown";
    console.warn(`[connect] choose project failed: ${failure}`);
  }
  if (failure) redirect(`${appPage}&error=${failure}`);
  // The project must exist AND belong to the Supabase organization that was connected.
  const project = projects?.find((candidate) => candidate.ref === parsed.data.ref && candidate.organizationSlug === sb.external_id);
  if (!project) redirect(`${appPage}&error=unknown`);

  const { error } = await db.from("apps").update({ supabase_project_ref: project.ref }).eq("id", appId).eq("org_id", org.id);
  if (error) {
    console.warn(`[connect] could not link the project: code=${error.code}`);
    redirect(`${appPage}&error=unknown`);
  }
  await recordAudit({ orgId: org.id, actorId: userId, action: "app.supabase_linked", metadata: { app_id: appId, project_ref: project.ref } });

  revalidatePath(`/o/${org.slug}`, "layout");
  redirect(appPage);
}

// ---------------------------------------------------------------------------------------------------------------------

export async function disconnectAction(formData: FormData): Promise<void> {
  const parsed = z.object({ slug: Slug, kind: z.enum(["github", "supabase"]) }).safeParse({ slug: text(formData, "slug"), kind: text(formData, "kind") });
  const slugOnly = Slug.safeParse(text(formData, "slug"));
  if (!parsed.success) redirect(slugOnly.success ? `/o/${slugOnly.data}/connect?error=unknown` : "/onboarding");

  const { org, userId } = await requireOrg(parsed.data.slug, ADMIN_ROLES);
  const page = `/o/${org.slug}/connect`;
  const db = await createClient();
  const { kind } = parsed.data;
  // The app page the button was pressed on: failures (and a Supabase disconnect) go back there.
  const appId = z.guid().safeParse(text(formData, "appId"));
  const fromPage = appId.success ? `${page}?app=${appId.data}` : page;
  const failedAt = (code: string) => `${fromPage}${appId.success ? "&" : "?"}error=${code}`;

  const connection = await findConnection(db, org.id, kind === "github" ? "github_app" : "supabase_oauth");
  let removedApps = 0;
  if (connection && kind === "github") {
    // Not while an index run is going: deleting its app would fail the run halfway, and its Voyage cost could not be logged.
    // (A run older than the stale limit is a dead one and doesn't block.)
    const since = new Date(Date.now() - STALE_AFTER_MS).toISOString();
    const running = await db.from("code_indexes").select("id").eq("org_id", org.id).in("status", ["queued", "running"]).gte("created_at", since).limit(1);
    if (running.error) redirect(failedAt("unknown"));
    if (running.data.length > 0) redirect(failedAt("already_indexing"));

    // Every app of this workspace came from this GitHub installation, so they go with it: the database deletes each app's
    // code index (map, chunks, vectors) in the same step. This is done first, so a failed delete leaves the connection in place and
    // the person can simply try again. If the revoke below fails afterwards, trying again also works (the delete then finds nothing).
    const removed = await db.from("apps").delete().eq("org_id", org.id).select("id");
    if (removed.error) {
      console.warn(`[connect] could not remove the apps on disconnect: code=${removed.error.code}`);
      // SWB05: an app has a running paid plan. The database refused the whole delete, so nothing was removed and Stripe is not left charging.
      redirect(failedAt(removed.error.code === "SWB05" ? "paid_plan" : "unknown"));
    }
    removedApps = removed.data?.length ?? 0;
  }
  if (connection) {
    // Deletes the token from Vault (Supabase) and removes the link. (back() and redirect() work by throwing, so they are never
    // called inside a try block: the outcome is kept and the redirect comes after.)
    let revoked = true;
    try {
      await revokeConnection(org.id, connection.id);
    } catch {
      console.warn(`[connect] could not revoke the ${kind} connection`);
      revoked = false;
    }
    if (revoked && kind === "supabase") {
      // No app points at a project we can't reach any more.
      const cleared = await db.from("apps").update({ supabase_project_ref: null }).eq("org_id", org.id);
      if (cleared.error) console.warn(`[connect] could not clear the projects on disconnect: code=${cleared.error.code}`);
    }
    await recordAudit({
      orgId: org.id,
      actorId: userId,
      action: `connection.${kind}.${revoked ? "revoked" : "revoke_failed"}`,
      metadata: { connection_id: connection.id, ...(kind === "github" ? { apps_removed: removedApps } : {}) },
    });
    if (!revoked) redirect(failedAt("unknown"));
  }

  revalidatePath(`/o/${org.slug}`, "layout"); // the app list and the links in the workspace bar
  // Disconnecting Supabase keeps the apps, so go back to the one the person was on. GitHub's removes them.
  redirect(kind === "supabase" ? fromPage : page);
}

// ---------------------------------------------------------------------------------------------------------------------

// The "Index my code" button. A thin wrapper: the real checks and work are in apps/[appId]/actions.ts.
export async function startIndexAction(formData: FormData): Promise<void> {
  await startIndex(text(formData, "slug"), text(formData, "appId"));
}
