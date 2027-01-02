import { Button } from "@repo/ui/components/button";
import { ArrowLeftIcon, PlusIcon } from "lucide-react";
import type { Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { z } from "zod";
import { ConnectView } from "@/components/connect/connect-view";
import { isAuditAIConfigured } from "@/env";
import { latestReadyIndex } from "@/lib/code-index/db";
import { loadConnectInput } from "@/lib/connect/load";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { startAuditAction } from "../apps/[appId]/audit/actions";
import { chooseProjectAction, chooseRepoAction, disconnectAction, startIndexAction } from "./actions";

export const metadata: Metadata = { title: "Connect your app" };

// "Index my code" runs after the click returns, on this page's time limit. 300 seconds is the most a function may run.
export const maxDuration = 300;

type SearchParams = { app?: string | string[]; error?: string | string[]; status?: string | string[]; step?: string | string[] };
const first = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);

// The three-step "Connect your app" page. It reads the workspace, my role, the connections and the app as ME (the database rules
// decide what I may see), and draws the state. All the choices are checked again on the server when a button is pressed.
export default async function Page({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const query = await searchParams;
  const { org, role } = await requireOrg(slug);

  const appId = first(query.app);
  if (appId !== undefined && !z.guid().safeParse(appId).success) notFound();
  const input = await loadConnectInput({ orgId: org.id, role, appId, status: first(query.status), step: first(query.step) });
  if (!input) notFound();
  // Step 3 offers "Run first audit" once the app has a finished code index (the server checks everything again when it is pressed).
  const ready = input.github.status === "connected" ? await latestReadyIndex({ orgId: org.id, appId: input.github.repo.appId }) : null;

  return (
    <div className="flex flex-col gap-4">
      <div className="mx-auto flex w-full max-w-3xl flex-wrap items-center justify-between gap-2">
        <Link href={`/o/${org.slug}`} className="flex items-center gap-1.5 text-sm font-medium text-muted-foreground hover:text-foreground">
          <ArrowLeftIcon aria-hidden className="size-4" />
          All apps
        </Link>
        {/* Only on an existing app's page: without an app, this page is already adding one. */}
        {appId && (ADMIN_ROLES as readonly string[]).includes(role) ? (
          <Button asChild variant="outline" size="lg" className="h-11">
            <Link href={`/o/${org.slug}/connect`}>
              <PlusIcon aria-hidden />
              Add another app
            </Link>
          </Button>
        ) : null}
      </div>
      {/* Keyed by app: switching apps in the top bar must not keep what was picked for the other one. */}
      <ConnectView
        key={appId ?? "new"}
        slug={org.slug}
        input={input}
        errorValue={query.error}
        audit={{ ready: ready !== null, ai: isAuditAIConfigured(), start: startAuditAction }}
        actions={{ chooseRepo: chooseRepoAction, chooseProject: chooseProjectAction, disconnect: disconnectAction, startIndex: startIndexAction }}
      />
    </div>
  );
}
