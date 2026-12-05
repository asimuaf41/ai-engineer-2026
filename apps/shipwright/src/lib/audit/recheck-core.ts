// What "Re-check" does after the person's role has been checked, with every outside thing passed in so it can be tested.
// Order matters: nothing is spent (the once-a-minute allowance, a request to the founder's project) before the finding is known to be
// this workspace's, checkable, and the founder's switch is on.
import { hasLiveCheck } from "../live/checks.ts";
import type { RecheckResult } from "./view-model.ts";

export type RecheckDeps = {
  loadFinding(): Promise<{ appId: string; ruleId: string; symbol: string | null; status: string } | null>; // filtered by the workspace
  isLiveOn(appId: string): Promise<boolean>;
  allow(): Promise<boolean>; // at most once per finding per minute
  prove(appId: string): Promise<{ rows: { summary: string }[]; message?: string }>;
};

export const RECHECK_LIMITED = "Try again in a minute";
const GONE = "We couldn't find this finding. Refresh the page.";
const CHANGED = "This finding has already changed. Refresh the page to see the latest.";
const NO_CHECK = "There is no live check for this kind of finding.";
const OFF = "Switch live checks on in Settings first.";
const NOTHING = "We couldn't check this just now. Please try again in a few minutes.";

export async function recheckCore(deps: RecheckDeps): Promise<{ result: RecheckResult; checked: { appId: string; ruleId: string } | null }> {
  const refuse = (message: string) => ({ result: { ok: false as const, message }, checked: null });
  const finding = await deps.loadFinding();
  if (!finding) return refuse(GONE);
  if (finding.status !== "open" && finding.status !== "proven") return refuse(CHANGED);
  if (!hasLiveCheck(finding.ruleId, finding.symbol)) return refuse(NO_CHECK);
  if (!(await deps.isLiveOn(finding.appId))) return refuse(OFF);
  if (!(await deps.allow())) return refuse(RECHECK_LIMITED);

  const outcome = await deps.prove(finding.appId);
  const row = outcome.rows[0];
  const checked = { appId: finding.appId, ruleId: finding.ruleId };
  return row ? { result: { ok: true, message: `Checked just now: ${row.summary}` }, checked } : { result: { ok: false, message: outcome.message ?? NOTHING }, checked };
}
