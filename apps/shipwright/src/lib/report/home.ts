// Everything the app home page needs, read on the server AS THE SIGNED-IN PERSON (the database rules decide what is visible).
// The report comes from getReport() directly: the page never calls its own /api/v1. No admin client here: whether a ready code
// index exists is read by the page (it needs the admin client) and passed in.
import "server-only";
import { canRunAgain, isStopped } from "@/lib/audit/stale";
import { runButtonState, type RunButton } from "@/lib/audit/view-model";
import type { RunSnapshot } from "@/lib/runs/progress";
import { loadScanSnapshot } from "@/lib/runs/snapshot";
import type { createClient } from "@/lib/supabase/server";
import { getReport } from "./get-report";
import type { HomeData } from "./home-types";

type Db = Awaited<ReturnType<typeof createClient>>;

export async function loadAppHome(args: { db: Db; slug: string; orgId: string; appId: string; canManage: boolean; hasReadyIndex: boolean; now?: Date }): Promise<HomeData | null> {
  const { db, orgId, appId } = args;
  const now = args.now ?? new Date();

  // The app must belong to THIS workspace. RLS only proves the person is a member of the app's own workspace, so without this a person
  // in two workspaces could open /o/A/apps/<app of B> and see B's report under A's address.
  const owned = await db.from("apps").select("id").eq("id", appId).eq("org_id", orgId).maybeSingle();
  if (owned.error) throw new Error(`Could not read the app (code ${owned.error.code}).`);
  if (!owned.data) return null;

  const report = await getReport(db, appId);
  if (!report) return null; // not a member, or no such app: the page answers 404 for both

  // The newest audit of any kind: it tells us if the last one failed, and gives the live card its first picture.
  const latest = await db
    .from("scans")
    .select("id, status, error, created_at, started_at, heartbeat_at, finished_at")
    .eq("org_id", orgId)
    .eq("app_id", appId)
    .order("created_at", { ascending: false })
    .limit(1)
    .maybeSingle();
  if (latest.error) throw new Error(`Could not read the latest audit (code ${latest.error.code}).`);
  const scan = latest.data;

  const active = scan !== null && (scan.status === "queued" || scan.status === "running");
  const lastSeen = scan ? (scan.heartbeat_at ?? scan.started_at ?? scan.created_at) : "";
  const { canManage } = args;
  const button: RunButton = runButtonState({
    canManage,
    hasReadyIndex: args.hasReadyIndex,
    scan: scan ? { status: scan.status, stopped: isStopped(scan.status, lastSeen, now), canRunAgain: canRunAgain(scan.status, lastSeen, now) } : null,
  });

  const progress: RunSnapshot | null = scan && active ? await loadScanSnapshot(db, orgId, scan) : null;
  const failed = scan !== null && (scan.status === "failed" || scan.status === "canceled");

  return {
    report,
    canFix: canManage,
    button,
    progress,
    activeScanId: scan && active ? scan.id : null,
    failedAudit: scan && failed ? { id: scan.id, canceled: scan.status === "canceled", reason: plainReason(scan.error), at: scan.finished_at ?? scan.created_at } : null,
  };
}

// The error text of an audit is written for people already (Day 19), but never trust a long one: cap it.
function plainReason(error: string | null): string {
  const text = (error ?? "").replace(/\s+/g, " ").trim();
  if (!text) return "Something went wrong. Nothing was lost.";
  return text.length > 160 ? `${text.slice(0, 157)}…` : text;
}
