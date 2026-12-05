// verifySite (Day 17): fetch the verification file from the app's own site and, if it matches, mark the site verified. Server only.
// The caller has already checked that the person is an owner or admin of the workspace; every query filters by it.
import "server-only";
import { loadLiveApp, markSiteVerified } from "@/lib/audit/db";
import { safeFetch } from "./safe-fetch";
import { VERIFY_TIMEOUT_MS, verifySiteCore, type VerifyResult } from "./verify-core";

export type { VerifyResult };

export function verifySite(input: { orgId: string; appId: string }): Promise<VerifyResult> {
  return verifySiteCore({
    loadApp: async () => {
      const app = await loadLiveApp(input);
      return app ? { productionUrl: app.productionUrl, token: app.siteVerifyToken } : null;
    },
    get: (url) => safeFetch(url, { maxBytes: 2_000, timeoutMs: VERIFY_TIMEOUT_MS }),
    markVerified: (checkedUrl) => markSiteVerified({ ...input, checkedUrl }),
  });
}
