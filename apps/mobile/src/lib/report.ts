// The phone's way to get the founder report. Today it reads the public demo endpoint (no sign-in); Day 26 changes the path below and
// adds the Authorization header next to x-shipwright-client. Same contract (ReportV1) as the website either way.
//
// The last good report lives in this module variable only (no AsyncStorage, so no new native package): leaving the Overview and
// coming back shows it at once, and closing the app forgets it.
import type { ReportV1 } from "@repo/ai/shared";
import { apiUrl } from "@/lib/api-url";
import { clientName } from "@/lib/client-name";
import { requestReport } from "@/lib/report-client";

let last: { report: ReportV1; etag: string | null } | null = null;

export const getLastReport = (): ReportV1 | null => last?.report ?? null;

export type FetchReportResult =
  | { kind: "ready"; report: ReportV1 }
  | { kind: "update_app" }
  | { kind: "offline" }
  | { kind: "busy"; retryAfter: number };

// 200 → the new report (kept). 304 → the report we already have. Anything else is one of the calm answers.
export async function fetchReport({ etag, signal }: { etag?: string | null; signal?: AbortSignal } = {}): Promise<FetchReportResult> {
  // Only ask "has it changed?" when there is a report to keep: a 304 with nothing in hand would leave the screen empty.
  const sendEtag = last ? (etag ?? last.etag) : null;
  const result = await requestReport({ url: apiUrl("/api/v1/demo/report"), client: clientName(), etag: sendEtag, signal });
  switch (result.kind) {
    case "ok":
      last = { report: result.report, etag: result.etag };
      return { kind: "ready", report: result.report };
    case "not_modified":
      // "Unchanged" but we hold nothing (it can only happen in a race): ask again, this time without the ETag, so a healthy server is not "offline".
      return last ? { kind: "ready", report: last.report } : fetchReport({ etag: null, signal });
    default:
      return result;
  }
}
