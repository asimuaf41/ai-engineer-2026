"use server";

// The ONLY place that mints a realtime token (Day 19). A token lets a browser listen to ONE channel (`run:<kind>:<id>`, topic "changed").
// A Server Action is a public endpoint, so everything is checked here again: the person must be a member of the workspace, and the
// scan (or fix) must belong to THAT workspace. Anything else is a plain 404, the same answer as for an id that doesn't exist.
// The message on the channel is only a nudge ("read the database again"), so even a token that leaked could never show data.
// The token is returned to the caller and never logged.
import { notFound } from "next/navigation";
import { getClientSubscriptionToken } from "inngest/react";
import { z } from "zod";
import { inngest } from "@/inngest/client";
import { runChannel } from "@/inngest/channels";
import { requireOrg } from "@/lib/orgs";
import { SLUG_PATTERN } from "@/lib/slug";
import { createClient } from "@/lib/supabase/server";

const Input = z.object({ slug: z.string().regex(SLUG_PATTERN), kind: z.enum(["scan", "fix"]), id: z.uuid() });

export async function getRunToken(slug: string, kind: "scan" | "fix", id: string): Promise<{ key: string; apiBaseUrl?: string }> {
  const parsed = Input.safeParse({ slug, kind, id });
  if (!parsed.success) notFound();

  const { org } = await requireOrg(parsed.data.slug);

  // Read as the signed-in person (RLS) AND filtered by this workspace: a run of another workspace is "not found".
  const db = await createClient();
  const found =
    parsed.data.kind === "scan"
      ? await db.from("scans").select("id").eq("id", parsed.data.id).eq("org_id", org.id).maybeSingle()
      : await db.from("fix_prs").select("id").eq("id", parsed.data.id).eq("org_id", org.id).maybeSingle();
  if (found.error) throw new Error(`Could not check the run (code ${found.error.code}).`);
  if (!found.data) notFound();

  const token = await getClientSubscriptionToken(inngest, { channel: runChannel({ kind: parsed.data.kind, id: parsed.data.id }), topics: ["changed"] });
  return { key: token.key, ...(token.apiBaseUrl ? { apiBaseUrl: token.apiBaseUrl } : {}) };
}
