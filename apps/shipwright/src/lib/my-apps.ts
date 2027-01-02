// Where the account menu's "My apps" link takes a signed-in founder. Pure code (no Next.js, no Supabase) so it is easy to test.
type Workspace = { id: string; name: string; slug: string };
type App = { id: string; orgId: string; repoFullName: string };

export type AppChoice = { id: string; repoFullName: string; orgName: string; href: string };
export type Destination = { redirect: string } | { choose: AppChoice[] };

// `orgs` are the workspaces I belong to, oldest first. One app: go to it. Several: let me choose. None: the next step.
export function destination(orgs: readonly Workspace[], apps: readonly App[]): Destination {
  const [first] = orgs;
  if (!first) return { redirect: "/onboarding" };

  const choices = apps.flatMap((app) => {
    const org = orgs.find((item) => item.id === app.orgId);
    return org ? [{ id: app.id, repoFullName: app.repoFullName, orgName: org.name, href: `/o/${org.slug}/apps/${app.id}` }] : [];
  });

  const [only] = choices;
  if (!only) return { redirect: `/o/${first.slug}/connect` };
  return choices.length === 1 ? { redirect: only.href } : { choose: choices };
}
