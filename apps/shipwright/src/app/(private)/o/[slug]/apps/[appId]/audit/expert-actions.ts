"use server";

// "Ask an expert" on a finding. A Server Action is a public endpoint, so everything is checked here again, whatever the page showed:
// the person must be a MEMBER of this workspace, and the finding must be one of this workspace's (the table itself does not check that).
// The request is saved through the signed-in person's own database connection: the policy "members ask an expert" only lets them
// write for their own workspace and as themselves. At most 5 requests per person per hour (counted from the table itself).
// It always answers with a plain object (never a thrown error). The message is private: it is never logged and never put in the audit log.
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { validateExpertMessage, type ExpertResult } from "@/lib/audit/view-model";
import { requireOrg } from "@/lib/orgs";
import { SLUG_PATTERN } from "@/lib/slug";
import { createClient } from "@/lib/supabase/server";

const Input = z.object({ slug: z.string().regex(SLUG_PATTERN), findingId: z.uuid(), message: z.string().max(10_000) });

const REQUESTS_PER_HOUR = 5;
const FAILED: ExpertResult = { ok: false, message: "We couldn't send that. Nothing was saved. Please try again in a few minutes." };

export async function askExpert(slug: string, findingId: string, message: string): Promise<ExpertResult> {
  const parsed = Input.safeParse({ slug, findingId, message });
  if (!parsed.success) return FAILED;
  const checked = validateExpertMessage(parsed.data.message);
  if (!checked.ok) return { ok: false, message: checked.error };

  // Not a member: a plain 404, like every other page of the workspace.
  const { org, userId } = await requireOrg(parsed.data.slug);

  try {
    const db = await createClient();

    // The finding must belong to this workspace (RLS also hides other workspaces' rows).
    const finding = await db.from("findings").select("id, app_id").eq("id", parsed.data.findingId).eq("org_id", org.id).maybeSingle();
    if (finding.error) {
      console.warn(`[expert] could not read the finding: code=${finding.error.code}`);
      return FAILED;
    }
    if (!finding.data) return { ok: false, message: "We couldn't find that finding. Refresh the page and try again." };

    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const recent = await db.from("expert_requests").select("id", { count: "exact", head: true }).eq("org_id", org.id).eq("created_by", userId).gte("created_at", since);
    if (recent.error) {
      console.warn(`[expert] could not count requests: code=${recent.error.code}`);
      return FAILED;
    }
    if ((recent.count ?? 0) >= REQUESTS_PER_HOUR) return { ok: false, message: "You've sent several requests in the last hour. Please wait a little before sending another." };

    const saved = await db
      .from("expert_requests")
      .insert({ org_id: org.id, app_id: finding.data.app_id, finding_id: finding.data.id, message: checked.message })
      .select("id")
      .single();
    if (saved.error) {
      console.warn(`[expert] could not save the request: code=${saved.error.code}`);
      return FAILED;
    }

    // The request is saved. The log line is an extra: if it fails, the person is still told it worked (recordAudit logs its own failure).
    await recordAudit({ orgId: org.id, actorId: userId, action: "expert_request.created", metadata: { expert_request_id: saved.data.id, finding_id: finding.data.id, app_id: finding.data.app_id } });
    return { ok: true };
  } catch (error) {
    console.warn(`[expert] could not send a request: ${error instanceof Error ? error.name : "unknown"}`);
    return FAILED;
  }
}
