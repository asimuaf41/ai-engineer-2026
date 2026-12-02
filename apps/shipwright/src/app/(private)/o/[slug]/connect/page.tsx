import type { Metadata } from "next";
import { ConnectView } from "@/components/connect/connect-view";
import { isAuditAIConfigured } from "@/env";
import { latestReadyIndex } from "@/lib/code-index/db";
import { loadConnectInput } from "@/lib/connect/load";
import { requireOrg } from "@/lib/orgs";
import { startAuditAction } from "../apps/[appId]/audit/actions";
import { chooseProjectAction, chooseRepoAction, disconnectAction, startIndexAction } from "./actions";

export const metadata: Metadata = { title: "Connect your app" };

// "Index my code" runs after the click returns, on this page's time limit. 300 seconds is the most a function may run.
export const maxDuration = 300;

type SearchParams = { error?: string | string[]; status?: string | string[]; step?: string | string[] };
const first = (value: string | string[] | undefined): string | undefined => (Array.isArray(value) ? value[0] : value);

// The three-step "Connect your app" page. It reads the workspace, my role, the connections and the app as ME (the database rules
// decide what I may see), and draws the state. All the choices are checked again on the server when a button is pressed.
export default async function Page({ params, searchParams }: { params: Promise<{ slug: string }>; searchParams: Promise<SearchParams> }) {
  const { slug } = await params;
  const query = await searchParams;
  const { org, role } = await requireOrg(slug);

  const input = await loadConnectInput({ orgId: org.id, role, status: first(query.status), step: first(query.step) });
  // Step 3 offers "Run first audit" once the app has a finished code index (the server checks everything again when it is pressed).
  const ready = input.github.status === "connected" ? await latestReadyIndex({ orgId: org.id, appId: input.github.repo.appId }) : null;

  return (
    <ConnectView
      slug={org.slug}
      input={input}
      errorValue={query.error}
      audit={{ ready: ready !== null, ai: isAuditAIConfigured(), start: startAuditAction }}
      actions={{ chooseRepo: chooseRepoAction, chooseProject: chooseProjectAction, disconnect: disconnectAction, startIndex: startIndexAction }}
    />
  );
}
