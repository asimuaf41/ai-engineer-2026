import { ChevronRightIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { PrivateHeader } from "@/components/org/private-header";
import { APP_SECTIONS, parseAppPath } from "@/lib/apps/sections";
import { requireUser } from "@/lib/auth";
import { destination } from "@/lib/my-apps";
import { listMyOrgs } from "@/lib/orgs";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Your apps" };

// Where the account menu's "My apps" link goes: straight to your app, or a short list if you have more than one.
// The account menu adds ?section=audit (or billing, settings) to land on that part of the app. Anything else is ignored.
export default async function Page({ searchParams }: { searchParams: Promise<{ section?: string | string[] }> }) {
  const query = (await searchParams).section;
  const section = APP_SECTIONS.find((item) => item.id === query && item.id !== "overview");
  await requireUser(section ? `/my-apps?section=${section.id}` : "/my-apps");
  const orgs = await listMyOrgs();

  // Read as me: the database rules (RLS) return only the apps of my workspaces.
  const { data, error } = await (await createClient()).from("apps").select("id, org_id, repo_full_name").order("repo_full_name");
  if (error) {
    console.warn(`[my-apps] could not list apps: code=${error.code}`);
    throw new Error(`Could not load your apps (database code ${error.code ?? "unknown"}).`);
  }

  const next = destination(
    orgs,
    (data ?? []).map((app) => ({ id: app.id, orgId: app.org_id, repoFullName: app.repo_full_name })),
  );
  // Only an app's address takes a section: "connect an app" and "create a workspace" stay as they are.
  const withSection = (href: string) => (section && parseAppPath(href) ? `${href}/${section.id}` : href);
  if ("redirect" in next) redirect(withSection(next.redirect));

  return (
    <>
      <PrivateHeader />
      <main id="main" tabIndex={-1} className="focus:outline-none">
        <div className="container-page flex justify-center py-12 sm:py-20">
          <div className="flex w-full max-w-md flex-col gap-4">
            <h1 className="text-h2 font-semibold">{section ? `Choose an app for ${section.label}` : "Choose an app"}</h1>
            <ul className="flex flex-col gap-2">
              {next.choose.map((app) => (
                <li key={app.id}>
                  <Link
                    href={withSection(app.href)}
                    className="flex min-h-14 items-center gap-3 rounded-xl border bg-card px-4 py-3 outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50"
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{app.repoFullName}</span>
                      <span className="block truncate text-sm text-muted-foreground">{app.orgName}</span>
                    </span>
                    <ChevronRightIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        </div>
      </main>
    </>
  );
}
