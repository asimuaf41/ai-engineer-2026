// Where may a live check look, and with what? (Day 17). Pure: every outside thing is passed in, so the rules can be tested.
//
// "none" is the safe answer. A hosted check needs ALL of: an active Supabase connection of this workspace, the founder's switch, a
// stored public key, and proof that the project belongs to the connected organization (an admin can type any project ref into the
// database, and we must never probe somebody else's project).
import type { Budget } from "./limits.ts";
import { isPublicKey } from "./public-key.ts";
import { LiveAuthError, type LiveTarget, type SqlRunner } from "./types.ts";

export type LiveApp = { id: string; orgId: string; supabaseProjectRef: string | null; publishableKey: string | null; liveChecksEnabled: boolean };
export type LiveConnection = { id: string; orgId: string; externalId: string; status: string };
export type SandboxSettings = { isProduction: boolean; appId?: string | undefined; supabaseUrl?: string | undefined; dbUrl?: string | undefined };

export type TargetDeps = {
  sandbox: SandboxSettings;
  findSupabaseConnection(orgId: string): Promise<LiveConnection | null>;
  getProject(connection: LiveConnection, ref: string, signal: AbortSignal): Promise<{ organizationSlug: string }>;
  hostedSql(connection: LiveConnection, ref: string): SqlRunner;
  sandboxSql(dbUrl: string): { run: SqlRunner; close(): Promise<void> };
};

const none = (reason: string): LiveTarget => ({ mode: "none", reason });
const PROJECT_REF = /^[a-z]{20}$/;
const LOCAL_HOSTS = new Set(["127.0.0.1", "localhost", "[::1]"]);

export function isLocalUrl(value: string): boolean {
  try {
    const url = new URL(value);
    // postgres.js lets "?host=" override the host in the URL, which would reach another machine.
    return LOCAL_HOSTS.has(url.hostname) && !url.searchParams.has("host");
  } catch {
    return false;
  }
}

export async function resolveLiveTargetCore(app: LiveApp, deps: TargetDeps, budget: Budget): Promise<LiveTarget> {
  const { sandbox } = deps;

  // The local sandbox: only the one app it was set up for, and never in production (whatever the settings say).
  if (!sandbox.isProduction && sandbox.appId && app.id === sandbox.appId) {
    const { supabaseUrl, dbUrl } = sandbox;
    if (!supabaseUrl || !dbUrl) return none("The sandbox settings are incomplete.");
    if (!isLocalUrl(supabaseUrl) || !isLocalUrl(dbUrl)) return none("The sandbox may only point at this computer.");
    if (!app.publishableKey || !isPublicKey(app.publishableKey)) return none("The sandbox has no public key yet.");
    const sql = deps.sandboxSql(dbUrl);
    return { mode: "sandbox", restUrl: `${supabaseUrl.replace(/\/+$/, "")}/rest/v1`, publicKey: app.publishableKey, runReadOnlySql: sql.run, close: sql.close };
  }

  const ref = app.supabaseProjectRef;
  if (!ref || !PROJECT_REF.test(ref)) return none("No Supabase project is chosen for this app.");
  if (!app.liveChecksEnabled) return none("Live checks are switched off for this app.");
  if (!app.publishableKey || !isPublicKey(app.publishableKey)) return none("Add your project's public key to run live checks.");
  const connection = await deps.findSupabaseConnection(app.orgId);
  if (!connection || connection.status !== "active") return none("Connect Supabase to run live checks.");

  // Ownership, before every run: the project must exist for this token AND sit in the organization that was connected.
  let project: { organizationSlug: string };
  try {
    project = await deps.getProject(connection, ref, budget.take());
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    if (status === 401 || status === 403 || (error as { name?: unknown }).name === "NeedsReconnectError") throw new LiveAuthError();
    if (status === 404) return none("That Supabase project isn't visible to the connected account.");
    throw error;
  }
  if (project.organizationSlug !== connection.externalId) return none("That Supabase project belongs to a different organization than the one you connected.");

  return { mode: "hosted", restUrl: `https://${ref}.supabase.co/rest/v1`, publicKey: app.publishableKey, runReadOnlySql: deps.hostedSql(connection, ref) };
}
