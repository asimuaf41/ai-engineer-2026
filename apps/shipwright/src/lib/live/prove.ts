// proveFindings (Day 17): checks an app's live database and saves proof for every finding it can check. Server only.
// All database access uses the ADMIN client, so every call filters by the workspace; the caller has already checked who is asking.
import "server-only";
import { createLiveFinding, findingsForProof, isScanRunning, loadLiveApp, saveProof, setLiveDetails } from "@/lib/audit/db";
import { SCAN_LIMITS, scanBundle } from "./bundle-scan";
import { RUN_TIMEOUT_MS, createBudget } from "./limits";
import { proveFindingsCore, type ProveResult } from "./prove-core";
import { sandboxSiteFor } from "./sandbox-site";
import { resolveLiveTarget } from "./target";

export type { ProveResult };

export async function proveFindings(input: { orgId: string; appId: string; scanId?: string; findingIds?: string[]; publicKeyOverride?: string; timeMs?: number }): Promise<ProveResult> {
  const { orgId, appId, scanId } = input;
  const app = await loadLiveApp({ orgId, appId });
  if (!app) throw Object.assign(new Error("No such app in this workspace"), { name: "LiveAppError" });
  // The database part never gets more than its own limit, even when the whole run may take longer (the website scan comes after it).
  const budget = createBudget({ runMs: Math.min(input.timeMs ?? RUN_TIMEOUT_MS, RUN_TIMEOUT_MS) });

  return proveFindingsCore(
    {
      budget,
      // publicKeyOverride is for the sandbox script only (the settings card that stores the key comes later).
      resolveTarget: () => resolveLiveTarget(input.publicKeyOverride ? { ...app, publishableKey: input.publicKeyOverride } : app, budget),
      listFindings: () => findingsForProof({ orgId, appId }),
      saveProof: async (findingId, draft) => {
        await saveProof({ orgId, findingId, checkId: draft.checkId, kind: draft.kind, result: draft.result, summary: draft.summary, data: draft.data });
      },
      setLiveStatus: async (status, message, ms) => {
        if (scanId) await setLiveDetails({ orgId, scanId, status, message, ms });
      },
      isScanRunning: async () => (scanId ? isScanRunning({ orgId, appId, scanId }) : false),
      saveLiveFinding: async (table) => {
        if (!scanId) throw Object.assign(new Error("A live finding needs a running scan"), { name: "LiveScanError" });
        return createLiveFinding({ orgId, appId, scanId, table });
      },
      // The website: the sandbox site for the sandbox app, otherwise the saved address ONLY once it is verified.
      // The founder's switch covers the website too (it does not apply to the development sandbox).
      resolveSite: async () => {
        const sandbox = sandboxSiteFor(appId);
        if (sandbox) return sandbox;
        if (!app.liveChecksEnabled) return { reason: "Live checks are switched off for this app." };
        return app.productionUrl && app.siteVerifiedAt ? { url: app.productionUrl } : null;
      },
      scanSite: (site, timeLeftMs) =>
        scanBundle(site.url, { allowLocalOrigin: site.allowLocalOrigin, ...(timeLeftMs === undefined ? {} : { limits: { runMs: Math.min(timeLeftMs, SCAN_LIMITS.runMs) } }) }),
      now: () => Date.now(),
    },
    { ...(input.findingIds ? { findingIds: input.findingIds } : {}), ...(input.timeMs === undefined ? {} : { timeMs: input.timeMs }) },
  );
}
