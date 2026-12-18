// The first picture of a live run (its steps), read on the server so a page is right on the first paint and after a reload.
// The browser keeps it fresh from there (use-run-progress). Read as the signed-in person: the database rules decide what is visible.
import "server-only";
import type { createClient } from "@/lib/supabase/server";
import { toScanStatus, toStepStatus, type RunSnapshot } from "./progress";

type Db = Awaited<ReturnType<typeof createClient>>;
export type ScanRowForSnapshot = { id: string; status: string; started_at: string | null; finished_at: string | null };

export async function loadScanSnapshot(db: Db, orgId: string, scan: ScanRowForSnapshot): Promise<RunSnapshot> {
  const steps = await db.from("run_steps").select("step, label, position, status, detail, attempt").eq("org_id", orgId).eq("scan_id", scan.id).order("position", { ascending: true });
  if (steps.error) throw new Error(`Could not read the steps (code ${steps.error.code}).`);
  return {
    scan: { status: toScanStatus(scan.status), startedAt: scan.started_at, finishedAt: scan.finished_at },
    steps: steps.data.map((step) => ({ step: step.step, label: step.label, position: step.position, status: toStepStatus(step.status), detail: step.detail, attempt: step.attempt })),
  };
}
