import { Badge } from "@repo/ui/components/badge";
import { Button } from "@repo/ui/components/button";
import { PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { STATUS_LABEL, appStatus } from "@/lib/apps/status";
import { STALE_AFTER_MS } from "@/lib/code-index/index-plan";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { createClient } from "@/lib/supabase/server";

export const metadata: Metadata = { title: "Apps" };

// A fixed time zone, so the date reads the same wherever the page is rendered.
const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });

// The apps of one workspace. Everything is read as the signed-in person, so the database rules decide what is visible.
export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { org, role } = await requireOrg(slug);
  const canManage = (ADMIN_ROLES as readonly string[]).includes(role);

  const db = await createClient();
  // For each app: its newest index run, whether any run is ready, and its newest finished audit. The limits apply per app.
  const { data, error } = await db
    .from("apps")
    .select("id, name, repo_full_name, latest_index:code_indexes(status, created_at), ready_index:code_indexes(id), last_audit:scans(score, finished_at, created_at)")
    .eq("org_id", org.id)
    .order("created_at", { ascending: true })
    .order("created_at", { referencedTable: "latest_index", ascending: false })
    .limit(1, { referencedTable: "latest_index" })
    .eq("ready_index.status", "ready")
    .limit(1, { referencedTable: "ready_index" })
    .eq("last_audit.status", "succeeded")
    .order("created_at", { referencedTable: "last_audit", ascending: false })
    .limit(1, { referencedTable: "last_audit" });
  if (error) {
    console.warn(`[apps] could not list apps: code=${error.code}`);
    throw new Error(`Could not load your apps (database code ${error.code ?? "unknown"}).`);
  }

  // A run older than the stale limit is a dead one (same rule as the "Index my code" button).
  const staleBefore = new Date(Date.now() - STALE_AFTER_MS).toISOString();
  const addApp = canManage ? (
    <Button asChild size="lg" className="h-11 w-fit">
      <Link href={`/o/${org.slug}/connect`}>
        <PlusIcon aria-hidden />
        Add app
      </Link>
    </Button>
  ) : null;

  return (
    <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-h1 font-semibold">Apps</h1>
        {data.length > 0 ? addApp : null}
      </header>

      {data.length === 0 ? (
        <div className="flex flex-col items-center gap-3 rounded-xl border border-dashed p-8 text-center">
          <h2 className="font-medium">No apps yet</h2>
          <p className="text-sm text-muted-foreground">
            {canManage ? "Add an app to connect its repository and check it." : "An owner or admin of this workspace can add one."}
          </p>
          {addApp}
        </div>
      ) : (
        <ul className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {data.map((app) => {
            const audit = app.last_audit[0];
            const latest = app.latest_index[0];
            const stale = latest !== undefined && Date.parse(latest.created_at) < Date.parse(staleBefore);
            const status = appStatus({ latestIndex: stale ? null : (latest?.status ?? null), hasReadyIndex: app.ready_index.length > 0, hasAudit: audit !== undefined });
            return (
              <li key={app.id} className="flex flex-col gap-3 rounded-xl border bg-card p-4">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <h2 className="truncate font-medium">
                      <Link href={`/o/${org.slug}/apps/${app.id}`} className="rounded-sm underline-offset-4 outline-none hover:underline focus-visible:ring-3 focus-visible:ring-ring/50">
                        {app.name}
                      </Link>
                    </h2>
                    <p className="truncate text-sm text-muted-foreground" title={app.repo_full_name}>
                      {app.repo_full_name}
                    </p>
                  </div>
                  <Badge variant="secondary" className="shrink-0">
                    {STATUS_LABEL[status]}
                  </Badge>
                </div>
                <p className="text-sm text-muted-foreground">
                  {audit ? `Last audit ${DATE.format(new Date(audit.finished_at ?? audit.created_at))}${audit.score === null ? "" : ` · score ${audit.score}`}` : "No audit yet"}
                </p>
                {/* Members see the connections too (read-only there). */}
                <Link href={`/o/${org.slug}/connect?app=${app.id}`} className="w-fit text-sm font-medium text-brand underline-offset-4 hover:underline">
                  {canManage && status !== "audited" ? "Finish setup" : "Connections"}
                  <span className="sr-only"> of {app.name}</span>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
