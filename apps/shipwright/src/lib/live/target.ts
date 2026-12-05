// The real wiring of resolveLiveTarget (Day 17): the database, the founder's Supabase access and the two SQL runners. Server only.
import "server-only";
import { z } from "zod";
import { env, isProduction } from "@/env";
import { createAdminClient } from "@/lib/supabase/admin";
import { mgmtGet } from "@/lib/supabase-mgmt/api";
import { NeedsReconnectError } from "@/lib/supabase-mgmt/errors";
import { getAccessToken, withSupabaseToken } from "@/lib/supabase-mgmt/client";
import { createBudget, type Budget } from "./limits";
import { runHostedReadOnlySql } from "./sql-hosted";
import { sandboxSql } from "./sql-sandbox";
import { resolveLiveTargetCore, type LiveApp, type TargetDeps } from "./target-core";
import { LiveAuthError, type LiveTarget } from "./types";

export type { LiveApp };

const Project = z.object({ organization_slug: z.string().min(1) });

const deps = (): TargetDeps => ({
  sandbox: { isProduction: isProduction(), appId: env.SHIPWRIGHT_SANDBOX_APP_ID, supabaseUrl: env.SHIPWRIGHT_SANDBOX_SUPABASE_URL, dbUrl: env.SHIPWRIGHT_SANDBOX_DB_URL },
  async findSupabaseConnection(orgId) {
    const { data, error } = await createAdminClient().from("connections").select("id, org_id, external_id, status").eq("org_id", orgId).eq("provider", "supabase_oauth").maybeSingle();
    if (error) throw Object.assign(new Error("Could not read the connection"), { name: "LiveDbError", code: error.code });
    return data ? { id: data.id, orgId: data.org_id, externalId: data.external_id, status: data.status } : null;
  },
  async getProject(connection, ref, signal) {
    // The request itself stops after 8 s at the latest (whichever signal fires first).
    const send: typeof fetch = (url, init) => fetch(url, { ...init, signal: init?.signal ? AbortSignal.any([init.signal, signal]) : signal });
    const project = await withSupabaseToken(connection, (token) => mgmtGet(`/v1/projects/${ref}`, token, Project, send));
    return { organizationSlug: project.organization_slug };
  },
  hostedSql: (connection, ref) => async (sql, signal) => {
    let accessToken: string;
    try {
      accessToken = await getAccessToken(connection);
    } catch (error) {
      // The token could not be renewed: that is "reconnect", not "couldn't read".
      if (error instanceof NeedsReconnectError) throw new LiveAuthError();
      throw error;
    }
    return runHostedReadOnlySql({ ref, accessToken, sql, signal });
  },
  sandboxSql,
});

export function resolveLiveTarget(app: LiveApp, budget: Budget = createBudget()): Promise<LiveTarget> {
  return resolveLiveTargetCore(app, deps(), budget);
}
