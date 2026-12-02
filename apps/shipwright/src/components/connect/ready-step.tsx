import { Button } from "@repo/ui/components/button";
import Link from "next/link";
import { IndexButton } from "./index-button";
import type { FormAction } from "./types";

// Step 3: a summary of what was chosen, and the buttons that read the code (build the search index) and run the first audit.
// Only owners and admins can start them (the server checks that again). The audit button appears once a finished index exists.
export function ReadyBody({
  slug,
  repo,
  project,
  canManage,
  startIndex,
  audit,
}: {
  slug: string;
  repo: { appId: string; fullName: string; defaultBranch: string };
  project: { name: string; region: string } | null;
  canManage: boolean;
  startIndex: FormAction;
  audit?: { ready: boolean; ai: boolean; start: FormAction } | undefined;
}) {
  const auditReady = audit?.ready === true;
  return (
    <>
      <dl className="grid gap-3 rounded-xl border bg-muted/40 p-4 text-sm sm:grid-cols-3">
        <div className="min-w-0">
          <dt className="text-muted-foreground">Repository</dt>
          <dd className="truncate font-medium" title={repo.fullName}>
            {repo.fullName}
          </dd>
        </div>
        <div className="min-w-0">
          <dt className="text-muted-foreground">Default branch</dt>
          <dd className="truncate font-medium">{repo.defaultBranch}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-muted-foreground">Supabase project</dt>
          <dd className="truncate font-medium">{project ? `${project.name} · ${project.region}` : "Not connected (optional)"}</dd>
        </div>
      </dl>
      <div className="flex flex-col gap-2">
        <div className="flex flex-wrap items-center gap-2">
          {canManage && auditReady && audit ? (
            <form action={audit.start}>
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="appId" value={repo.appId} />
              <IndexButton describedBy="first-scan-note" label="Run first audit" pendingLabel="Starting the audit…" />
            </form>
          ) : canManage ? (
            <form action={startIndex}>
              <input type="hidden" name="slug" value={slug} />
              <input type="hidden" name="appId" value={repo.appId} />
              <IndexButton describedBy="first-scan-note" />
            </form>
          ) : (
            <Button type="button" size="lg" className="h-11" disabled aria-describedby="first-scan-note">
              {auditReady ? "Run first audit" : "Index my code"}
            </Button>
          )}
          <Button asChild variant="outline" size="lg" className="h-11">
            <Link href={`/o/${slug}/apps/${repo.appId}/code`}>View code index</Link>
          </Button>
          <Button asChild variant="outline" size="lg" className="h-11">
            <Link href="/demo">See a sample report</Link>
          </Button>
        </div>
        <p id="first-scan-note" className="text-sm text-muted-foreground">
          {!canManage
            ? "Ask an admin to start this."
            : auditReady
              ? audit?.ai
                ? "Your code is indexed. The audit runs our rule checks and five AI reviewers (security, database access, performance, AI cost and Supabase settings). It takes a few minutes."
                : "Your code is indexed. AI review isn't switched on here yet, so the audit runs our rule checks only. It takes a few seconds."
              : "We read your code on our servers and keep a searchable copy. When that is ready, you can run your first audit."}
        </p>
      </div>
    </>
  );
}
