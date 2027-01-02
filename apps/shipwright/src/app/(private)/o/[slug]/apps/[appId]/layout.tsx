import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { z } from "zod";
import { AppTabs } from "@/components/org/app-tabs";
import { requireOrg } from "@/lib/orgs";
import { createClient } from "@/lib/supabase/server";

type Props = { children: ReactNode; params: Promise<{ slug: string; appId: string }> };

// Every page of one app sits under its tabs. An app of another workspace (or none) is a plain 404.
export default async function AppLayout({ children, params }: Props) {
  const { slug, appId } = await params;
  const { org } = await requireOrg(slug);
  if (!z.guid().safeParse(appId).success) notFound();

  // Read as me (RLS), with the workspace in the filter.
  const { data, error } = await (await createClient()).from("apps").select("id").eq("id", appId).eq("org_id", org.id).maybeSingle();
  if (error) {
    console.warn(`[apps] could not read the app: code=${error.code}`);
    throw new Error(`Could not load this app (database code ${error.code ?? "unknown"}).`);
  }
  if (!data) notFound();

  return (
    <>
      <AppTabs slug={org.slug} appId={data.id} />
      {children}
    </>
  );
}
