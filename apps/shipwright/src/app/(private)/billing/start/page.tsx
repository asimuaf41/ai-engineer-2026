import type { Metadata } from "next";
import Link from "next/link";
import { notFound, redirect } from "next/navigation";
import { PrivateHeader } from "@/components/org/private-header";
import { requireUser } from "@/lib/auth";
import { billingHref, parseStartPlan, START_TITLE, startDestination, type StartApp } from "@/lib/billing/start-core";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Choose an app", robots: { index: false, follow: false } };

const one = <T,>(value: T | T[] | null | undefined): T | null => (Array.isArray(value) ? (value[0] ?? null) : (value ?? null));

// The buy buttons on /pricing lead here. Signed out: login, then back to this same address. Signed in: one app goes straight to its
// billing page; several apps get a small picker; none sends you to connect one. The apps are read as the person (the database decides).
export default async function Page({ searchParams }: { searchParams: Promise<{ plan?: string | string[] }> }) {
  const plan = parseStartPlan((await searchParams).plan);
  if (!plan) notFound();
  await requireUser(`/billing/start?plan=${plan}`);

  const db = await createClient();
  const { data, error } = await db.from("apps").select("id, repo_full_name, orgs!inner(slug)").order("created_at", { ascending: true }).limit(50);
  if (error) throw new Error(`Could not load your apps (database code ${error.code ?? "unknown"}).`);
  const apps: StartApp[] = [];
  for (const row of data ?? []) {
    const slug = one(row.orgs)?.slug;
    if (slug) apps.push({ orgSlug: slug, appId: row.id, name: row.repo_full_name });
  }

  const destination = startDestination(plan, apps);
  if (destination.kind === "no_apps") redirect("/onboarding");
  if (destination.kind === "redirect") redirect(destination.href);

  return (
    <>
      <PrivateHeader />
      <main id="main" tabIndex={-1} className="focus:outline-none">
        <div className="container-page flex justify-center py-16 sm:py-24">
          <section aria-labelledby="pick-title" className="flex w-full max-w-md flex-col gap-4">
            <h1 id="pick-title" className="text-2xl font-semibold tracking-tight">
              {START_TITLE[plan]}
            </h1>
            <p className="text-sm text-muted-foreground">Plans are per app. You can buy for another app later.</p>
            <ul className="flex flex-col gap-2">
              {destination.apps.map((app) => (
                <li key={`${app.orgSlug}-${app.appId}`}>
                  <Link href={billingHref(app, plan)} className="flex min-h-11 items-center rounded-lg border px-3 text-sm font-medium outline-none hover:bg-accent focus-visible:ring-3 focus-visible:ring-ring/50 [overflow-wrap:anywhere]">
                    {app.name}
                  </Link>
                </li>
              ))}
            </ul>
          </section>
        </div>
      </main>
    </>
  );
}
