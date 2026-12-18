// Reads one app's founder report AS THE CALLER. The database function is SECURITY INVOKER, so row-level security decides
// what comes back: an app the caller is not a member of looks exactly like an app that does not exist (null).
import "server-only";
import type { Database } from "@repo/db";
import { ReportV1 } from "@repo/ai/shared";
import type { SupabaseClient } from "@supabase/supabase-js";
import { getSupabasePublicConfig } from "@/lib/env.client";
import { mapReport } from "./map-report";

// Both mean "we could not give you a valid report right now"; the route answers 500 report_unavailable for either.
export class ReportShapeError extends Error {
  constructor() {
    super("The report did not match ReportV1.");
    this.name = "ReportShapeError";
  }
}

export class ReportReadError extends Error {
  constructor() {
    super("The database could not build the report.");
    this.name = "ReportReadError";
  }
}

export async function getReport(supabase: SupabaseClient<Database>, appId: string): Promise<ReportV1 | null> {
  const { data, error } = await supabase.rpc("app_report", { p_app_id: appId });
  if (error) {
    // The code, name and message of a database error carry no customer data (one line, cut to 200 characters); the app id and the rows
    // are never logged. The host is the PUBLIC database address (it ships in the browser anyway): it shows WHICH database answered.
    const message = error.message.replace(/\s+/g, " ").trim().slice(0, 200);
    const config = getSupabasePublicConfig();
    const host = config ? new URL(config.url).host : "not-configured";
    console.error(`[report] app_report failed: code=${error.code} name=${error.name} message="${message}" host=${host}`);
    throw new ReportReadError();
  }
  if (data === null) return null;

  const parsed = ReportV1.safeParse(mapReport(data));
  if (!parsed.success) {
    // Only WHERE it went wrong (field paths), never the data.
    const paths = parsed.error.issues.map((issue) => issue.path.join(".") || "(root)").slice(0, 10);
    console.error(`[report] shape check failed at: ${paths.join(", ")}`);
    throw new ReportShapeError();
  }
  return parsed.data;
}
