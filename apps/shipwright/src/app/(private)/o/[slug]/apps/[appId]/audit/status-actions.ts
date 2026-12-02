"use server";

// "Dismiss" and "Reopen" on a finding. A Server Action is a public endpoint, so everything is checked here again, whatever the page showed:
// the person must be a MEMBER of this workspace, and the finding must be one of this workspace's.
// The change goes through the signed-in person's own database connection, so the database rules (RLS) still have the last word:
// they allow only "open" and "dismissed", and only the status column. A click can never mark anything "fixed".
// Known limit: Reopen always gives "open", so a dismissed "proven" finding comes back as plain "open" (the schema has no place for the old value).
// It always answers with a plain object (never a thrown error) and logs only codes: never a title, a quote or any code.
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { statusesBefore, type StatusResult, type StatusTarget } from "@/lib/audit/view-model";
import { requireOrg } from "@/lib/orgs";
import { SLUG_PATTERN } from "@/lib/slug";
import { createClient } from "@/lib/supabase/server";

const Input = z.object({ slug: z.string().regex(SLUG_PATTERN), findingId: z.uuid(), target: z.enum(["dismissed", "open"]) });

const FAILED: StatusResult = { ok: false, message: "We couldn't save that. Nothing was changed. Please try again." };
const CHANGED: StatusResult = { ok: false, message: "This finding has already changed. Refresh the page to see the latest." };

export async function setFindingStatus(slug: string, findingId: string, target: StatusTarget): Promise<StatusResult> {
  const parsed = Input.safeParse({ slug, findingId, target });
  if (!parsed.success) return FAILED;

  // Not a member: a plain 404, like every other page of the workspace.
  const { org, userId } = await requireOrg(parsed.data.slug);

  try {
    const db = await createClient();
    const { data, error } = await db
      .from("findings")
      .update({ status: parsed.data.target })
      .eq("id", parsed.data.findingId)
      .eq("org_id", org.id)
      .in("status", statusesBefore(parsed.data.target))
      .select("id, app_id, rule_id");
    if (error) {
      console.warn(`[audit] could not change a finding: code=${error.code}`);
      return FAILED;
    }
    const changed = data[0];
    if (!changed) return CHANGED; // not in this workspace, gone, or already in that state (two tabs)

    // The change is saved. The log line and the page refresh are extras: if either fails, the person is still told it worked.
    try {
      await recordAudit({
        orgId: org.id,
        actorId: userId,
        action: parsed.data.target === "dismissed" ? "finding.dismissed" : "finding.reopened",
        metadata: { finding_id: changed.id, app_id: changed.app_id, rule_id: changed.rule_id },
      });
      revalidatePath(`/o/${org.slug}/apps/${changed.app_id}/audit`);
    } catch (error) {
      console.warn(`[audit] finding changed, but the follow-up failed: ${error instanceof Error ? error.name : "unknown"}`);
    }
    return { ok: true };
  } catch (error) {
    console.warn(`[audit] could not change a finding: ${error instanceof Error ? error.name : "unknown"}`);
    return FAILED;
  }
}
