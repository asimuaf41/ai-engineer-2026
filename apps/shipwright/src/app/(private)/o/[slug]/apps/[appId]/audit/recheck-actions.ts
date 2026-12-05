"use server";

// "Re-check" on a finding. A Server Action is a public endpoint, so everything is checked here again, whatever the page showed:
// the person must be an OWNER or ADMIN of this workspace and the finding must be one of this workspace's. At most one run per finding
// per minute. The check itself only reads (see lib/live). It always answers with a plain object and logs only names and codes.
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { loadFindingForRecheck, loadLiveApp } from "@/lib/audit/db";
import { recheckCore } from "@/lib/audit/recheck-core";
import type { RecheckResult } from "@/lib/audit/view-model";
import { proveFindings } from "@/lib/live/prove";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { allowRecheck } from "@/lib/search-rate-limit";
import { SLUG_PATTERN } from "@/lib/slug";

const Input = z.object({ slug: z.string().regex(SLUG_PATTERN), findingId: z.uuid() });
const FAILED: RecheckResult = { ok: false, message: "We couldn't check this just now. Please try again." };

export async function recheckFinding(slug: string, findingId: string): Promise<RecheckResult> {
  const parsed = Input.safeParse({ slug, findingId });
  if (!parsed.success) return FAILED;

  const { org, userId } = await requireOrg(parsed.data.slug, ADMIN_ROLES);
  const ids = { orgId: org.id, findingId: parsed.data.findingId };

  try {
    const { result, checked } = await recheckCore({
      loadFinding: () => loadFindingForRecheck(ids),
      isLiveOn: async (appId) => (await loadLiveApp({ orgId: org.id, appId }))?.liveChecksEnabled === true,
      allow: async () => (await allowRecheck(parsed.data.findingId)).ok,
      prove: (appId) => proveFindings({ orgId: org.id, appId, findingIds: [parsed.data.findingId] }),
    });
    if (checked) {
      // The proof is saved. The log line and the page refresh are extras: if either fails, the person still gets the answer.
      try {
        await recordAudit({ orgId: org.id, actorId: userId, action: "finding.rechecked", metadata: { finding_id: parsed.data.findingId, app_id: checked.appId, rule_id: checked.ruleId } });
        revalidatePath(`/o/${org.slug}/apps/${checked.appId}/audit`);
      } catch (error) {
        console.warn(`[audit] re-checked, but the follow-up failed: ${error instanceof Error ? error.name : "unknown"}`);
      }
    }
    return result;
  } catch (error) {
    console.warn(`[audit] re-check failed: ${error instanceof Error ? error.name : "unknown"}`);
    return FAILED;
  }
}
