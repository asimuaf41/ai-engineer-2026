"use server";

// The "Live checks" card. A Server Action is a public endpoint, so everything is checked here again, whatever the page showed:
// the person must be an OWNER or ADMIN of this workspace and the app must be one of its apps.
// Saving goes through the signed-in person's own database connection (RLS and column grants have the last word). A secret key is
// refused before it gets near the database, and no key, token or address with a query is ever logged.
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { checkKeyInput } from "@/lib/live/key-input";
import type { SaveResult } from "@/lib/live/settings-view";
import { checkSiteUrl } from "@/lib/live/site-url";
import { verifySite } from "@/lib/live/verify-site";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { SLUG_PATTERN } from "@/lib/slug";
import { createClient } from "@/lib/supabase/server";

const Ids = z.object({ slug: z.string().regex(SLUG_PATTERN), appId: z.uuid() });
const Input = z.object({ url: z.string().max(500), key: z.string().max(2000), enabled: z.boolean() });
const FAILED = "We couldn't save that. Nothing was changed. Please try again.";

export async function saveLiveSettings(slug: string, appId: string, input: { url: string; key: string; enabled: boolean }): Promise<SaveResult> {
  const ids = Ids.safeParse({ slug, appId });
  const values = Input.safeParse(input);
  if (!ids.success || !values.success) return { ok: false, message: FAILED };

  const { org, userId } = await requireOrg(ids.data.slug, ADMIN_ROLES);

  const url = checkSiteUrl(values.data.url);
  const key = checkKeyInput(values.data.key);
  if (!url.ok || !key.ok) return { ok: false, ...(!url.ok ? { urlError: url.error } : {}), ...(!key.ok ? { keyError: key.error } : {}) };

  try {
    const db = await createClient();
    const { data, error } = await db
      .from("apps")
      .update({ production_url: url.url, supabase_publishable_key: key.key, live_checks_enabled: values.data.enabled })
      .eq("id", ids.data.appId)
      .eq("org_id", org.id)
      .select("id");
    if (error) {
      console.warn(`[settings] could not save live settings: code=${error.code}`);
      return { ok: false, message: FAILED };
    }
    if (data.length !== 1) return { ok: false, message: "We couldn't find this app. Refresh the page." };
    await recordAudit({ orgId: org.id, actorId: userId, action: "app.live_settings.updated", metadata: { app_id: ids.data.appId, enabled: values.data.enabled, has_url: url.url !== null, has_key: key.key !== null } });
    revalidatePath(`/o/${org.slug}/apps/${ids.data.appId}/settings`);
    return { ok: true, url: url.url };
  } catch (error) {
    console.warn(`[settings] could not save live settings: ${error instanceof Error ? error.name : "unknown"}`);
    return { ok: false, message: FAILED };
  }
}

export async function verifySiteAction(slug: string, appId: string): Promise<{ ok: true } | { ok: false; reason: string }> {
  const ids = Ids.safeParse({ slug, appId });
  if (!ids.success) return { ok: false, reason: "We couldn't check just now. Refresh the page and try again." };

  const { org, userId } = await requireOrg(ids.data.slug, ADMIN_ROLES);
  try {
    // verifySite reads the app filtered by this workspace, so another workspace's app id finds nothing.
    const result = await verifySite({ orgId: org.id, appId: ids.data.appId });
    if (result.ok) {
      await recordAudit({ orgId: org.id, actorId: userId, action: "app.site.verified", metadata: { app_id: ids.data.appId } });
      revalidatePath(`/o/${org.slug}/apps/${ids.data.appId}/settings`);
    }
    return result;
  } catch (error) {
    console.warn(`[settings] site verification failed: ${error instanceof Error ? error.name : "unknown"}`);
    return { ok: false, reason: "We couldn't check just now. Please try again in a few minutes." };
  }
}
