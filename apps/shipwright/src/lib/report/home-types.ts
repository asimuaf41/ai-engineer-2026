// The data the app home page shows. Plain data only (no functions), so a Server Component can hand it to client components.
import type { ReportV1 } from "@repo/ai/shared";
import type { RunButton } from "@/lib/audit/view-model";
import type { RunSnapshot } from "@/lib/runs/progress";

export type FailedAudit = { id: string; canceled: boolean; reason: string; at: string };

export type HomeData = {
  report: ReportV1;
  canFix: boolean; // owner or admin: may start a fix
  button: RunButton; // which "Run audit" button to show
  progress: RunSnapshot | null; // the live card's first picture, only while an audit is queued or running
  activeScanId: string | null;
  failedAudit: FailedAudit | null; // the newest audit failed or was stopped: the report below is from the one before
};
