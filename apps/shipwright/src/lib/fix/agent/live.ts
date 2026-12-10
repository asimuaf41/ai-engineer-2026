// The real wiring of the fix agent: our database, GitHub (read only), the code search and Claude. Server only.
// The organization, app and commit are bound here, so the model never sees or chooses an id.
import "server-only";
import { fixCostOf, fixModel, fixProviderOptions, FIX_MODEL } from "@/lib/ai/models";
import { loadAuditInputs } from "@/lib/audit/db";
import { getAppForIndex } from "@/lib/code-index/db";
import { searchCode } from "@/lib/code-index/search";
import type { FixFinding } from "@/lib/fix/db";
import { loadGithubInstallation } from "@/lib/fix/db";
import { RepoReadError } from "@/lib/fix/repo-errors";
import { readFileAtSha } from "@/lib/fix/repo-files";
import { runFixAgent, type FixAgentResult } from "./run-fix-agent";
import { MAX_HITS } from "./tools";

export async function runFixAgentLive(input: { orgId: string; finding: FixFinding; indexId: string; baseSha: string; abortSignal: AbortSignal }): Promise<FixAgentResult> {
  const { orgId, finding, indexId, baseSha } = input;
  const appId = finding.appId;
  const app = await getAppForIndex({ orgId, appId });
  const installationId = await loadGithubInstallation({ orgId, appId });
  if (!app || installationId === null) throw new RepoReadError();
  const repo = { installationId, repoFullName: app.repoFullName };
  const inputs = await loadAuditInputs({ orgId, appId, indexId });

  input.abortSignal.throwIfAborted(); // the reads above were too slow: don't start a paid run nobody will see
  return runFixAgent(finding, {
    abortSignal: input.abortSignal,
    model: fixModel(),
    modelId: FIX_MODEL.id,
    providerOptions: fixProviderOptions(),
    costOf: fixCostOf,
    resolves: [finding.fingerprint],
    repo: {
      paths: new Set(inputs.files.map((file) => file.path)),
      envVars: inputs.files.flatMap((file) => file.envVars),
      rules: { files: inputs.files, chunksByPath: inputs.chunksByPath },
      readFile: (path) => readFileAtSha(repo, path, baseSha),
      searchCode: async (query) => (await searchCode({ orgId, appId, query, limit: MAX_HITS })).hits,
    },
  });
}
