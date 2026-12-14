// The real database and GitHub for open-pr-core.ts. Server only.
//
// This is the one place where Shipwright can write to a repository, and only the calls listed below exist for it. Callers check that
// the person is an owner or admin first, and the database already holds their approval of the exact diff.
import "server-only";
import { getAppForIndex } from "@/lib/code-index/db";
import { claimFixForPr, failFix, loadFixForPr, loadGithubInstallation, markFixOpened, setFixPrState } from "@/lib/fix/db";
import { checkFreshWith, openPrWith, refreshPrWith, type FreshResult, type OpenPrResult, type PrClient, type PrContext, type PrDeps, type RefreshResult } from "@/lib/fix/github/open-pr-core";
import { freshInstallationOctokit, installationInfo, installationOctokit } from "@/lib/github/app";

const REFRESH_TIMEOUT_MS = 5_000;
const VISIBILITY_TIMEOUT_MS = 3_000;

async function prClient(installationId: number, signal: AbortSignal, octokit = installationOctokit): Promise<PrClient> {
  const { rest } = await octokit(installationId);
  const request = { signal };
  return {
    repos: {
      get: (args) => rest.repos.get({ ...args, request }),
      getContent: (args) => rest.repos.getContent({ ...args, request }),
      compareCommitsWithBasehead: (args) => rest.repos.compareCommitsWithBasehead({ ...args, request }),
    },
    git: {
      getRef: (args) => rest.git.getRef({ ...args, request }),
      getCommit: (args) => rest.git.getCommit({ ...args, request }),
      getTree: (args) => rest.git.getTree({ ...args, request }),
      createBlob: (args) => rest.git.createBlob({ ...args, request }),
      createTree: (args) => rest.git.createTree({ ...args, request }),
      createCommit: (args) => rest.git.createCommit({ ...args, request }),
      createRef: (args) => rest.git.createRef({ ...args, request }),
    },
    pulls: {
      list: (args) => rest.pulls.list({ ...args, request }),
      get: (args) => rest.pulls.get({ ...args, request }),
      create: (args) => rest.pulls.create({ ...args, request }),
    },
  };
}

function depsFor({ orgId, fixId }: { orgId: string; fixId: string }): PrDeps {
  return {
    load: async (): Promise<PrContext | null> => {
      const found = await loadFixForPr({ orgId, fixId });
      if (!found) return null;
      const app = await getAppForIndex({ orgId, appId: found.appId });
      if (!app) return null;
      // The connection is read now: it may have moved to another app since the fix was made.
      const installationId = await loadGithubInstallation({ orgId, appId: found.appId });
      return { fix: found.fix, finding: found.finding, app, installationId };
    },
    installation: (installationId, signal) => installationInfo(installationId, signal),
    client: (installationId, signal) => prClient(installationId, signal),
    claim: () => claimFixForPr({ orgId, fixId }),
    markOpened: (input) => markFixOpened({ orgId, fixId, ...input }),
    setState: (state) => setFixPrState({ orgId, fixId, state }),
    fail: (error, status) => failFix({ orgId, fixId, error, status }),
  };
}

// Opening writes, so it uses a token made now.
export const openFixPr = (input: { orgId: string; fixId: string }): Promise<OpenPrResult> =>
  openPrWith({ ...depsFor(input), client: (installationId, signal) => prClient(installationId, signal, freshInstallationOctokit) });

// The workflow's version: unexpected errors are thrown as they are (it reads their status and decides), not turned into sentences.
export const openFixPrForWorkflow = (input: { orgId: string; fixId: string }): Promise<OpenPrResult> =>
  openPrWith({ ...depsFor(input), client: (installationId, signal) => prClient(installationId, signal, freshInstallationOctokit) }, { rethrow: true });

// Read only: has the code changed since the fix was made?
export const checkFixFresh = (input: { orgId: string; fixId: string }): Promise<FreshResult> => checkFreshWith(depsFor(input));

export const refreshPrState = (input: { orgId: string; fixId: string }): Promise<RefreshResult> => refreshPrWith(depsFor(input), AbortSignal.timeout(REFRESH_TIMEOUT_MS));

// Only for the warning before approval. null = we don't know.
export async function repoIsPublic(input: { orgId: string; appId: string }): Promise<boolean | null> {
  try {
    const app = await getAppForIndex(input);
    const installationId = await loadGithubInstallation(input);
    const [owner, repo] = app?.repoFullName.split("/") ?? [];
    if (installationId === null || !owner || !repo) return null;
    const client = await prClient(installationId, AbortSignal.timeout(VISIBILITY_TIMEOUT_MS));
    return !(await client.repos.get({ owner, repo })).data.private;
  } catch (error) {
    console.warn(`[fix-pr] could not read the repo visibility: ${error instanceof Error ? error.name : "unknown"}`);
    return null;
  }
}
