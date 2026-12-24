// Reads the reports for ONE org's digest. The server reads them with the admin client (there is no signed-in user on a cron), so RLS
// does not protect us here: this is the one place in the app that reads reports as the server, and the org check is ours.
// Guard: only apps whose row says org_id = this org are read, even if the list query returned something else. The database
// access is passed in, so the guard is unit-tested without a database.
import type { ReportV1 } from "@repo/ai/shared";
import type { DigestInput } from "./digest-core.ts";

export type OrgApp = { id: string; orgId: string; name: string };

export type CollectDeps = {
  listApps: (orgId: string) => Promise<OrgApp[]>;
  readReport: (appId: string) => Promise<ReportV1 | null>;
  appHref: (appId: string) => string;
};

export async function collectInputs(orgId: string, deps: CollectDeps): Promise<DigestInput[]> {
  const apps = (await deps.listApps(orgId)).filter((app) => app.orgId === orgId);
  const inputs: DigestInput[] = [];
  // One by one, not all at once: an org with many apps must not open many database calls at the same time.
  for (const app of apps) {
    let report: DigestInput["report"];
    try {
      report = await deps.readReport(app.id);
    } catch {
      // getReport already logged the reason (codes only). This app says "Couldn't load this week's numbers"; the rest still send.
      report = "failed";
    }
    inputs.push({ id: app.id, name: app.name, href: deps.appHref(app.id), report });
  }
  return inputs;
}
