"use server";

// "Hire a senior dev" on the billing page: an owner or admin sends a request; it is saved through the signed-in person's OWN database
// connection, with the four columns the table lets them write (the money columns are ours to set). The message is private: never logged.
// At most 5 requests per person per hour (counted from the table). It always answers with a plain object, never a thrown error.
import { z } from "zod";
import { validateExpertMessage } from "@/lib/audit/view-model";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { SLUG_PATTERN } from "@/lib/slug";
import { createClient } from "@/lib/supabase/server";

const Input = z.object({ slug: z.string().regex(SLUG_PATTERN), appId: z.uuid(), message: z.string().max(10_000) });

export type ExpertRequestResult = { ok: true } | { ok: false; message: string };

const REQUESTS_PER_HOUR = 5;
const FAILED: ExpertRequestResult = { ok: false, message: "We couldn't send that. Nothing was saved. Please try again in a few minutes." };

export async function requestExpert(slug: string, appId: string, message: string): Promise<ExpertRequestResult> {
  const parsed = Input.safeParse({ slug, appId, message });
  if (!parsed.success) return FAILED;
  const checked = validateExpertMessage(parsed.data.message);
  if (!checked.ok) return { ok: false, message: checked.error };

  const { org, role, userId } = await requireOrg(parsed.data.slug);
  if (!(ADMIN_ROLES as readonly string[]).includes(role)) return { ok: false, message: "Only owners and admins can ask an expert for a quote." };

  try {
    const db = await createClient();
    // The app must be one of this workspace's (row security hides other workspaces' apps).
    const app = await db.from("apps").select("id").eq("id", parsed.data.appId).eq("org_id", org.id).maybeSingle();
    if (app.error) {
      console.warn(`[expert] could not read the app: code=${app.error.code}`);
      return FAILED;
    }
    if (!app.data) return { ok: false, message: "We couldn't find that app. Refresh the page and try again." };

    const since = new Date(Date.now() - 60 * 60 * 1000).toISOString();
    const recent = await db.from("expert_requests").select("id", { count: "exact", head: true }).eq("org_id", org.id).eq("created_by", userId).gte("created_at", since);
    if (recent.error) {
      console.warn(`[expert] could not count requests: code=${recent.error.code}`);
      return FAILED;
    }
    if ((recent.count ?? 0) >= REQUESTS_PER_HOUR) return { ok: false, message: "You've sent several requests in the last hour. Please wait a little before sending another." };

    // Exactly these four columns: the table refuses any other.
    const saved = await db.from("expert_requests").insert({ org_id: org.id, app_id: app.data.id, finding_id: null, message: checked.message });
    if (saved.error) {
      console.warn(`[expert] could not save the request: code=${saved.error.code}`);
      return FAILED;
    }
    return { ok: true };
  } catch (error) {
    console.warn(`[expert] could not send: ${error instanceof Error ? error.name : "unknown"}`);
    return FAILED;
  }
}
