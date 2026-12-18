// GET /api/v1/apps/:appId/report → the founder report (ReportV1) for the web dashboard AND the phone.
// Read as the calling user, so row-level security decides. A missing app and someone else's app both answer 404 "not_found".
// No CORS headers on purpose: native apps don't need them, and other websites shouldn't call this.
import { createHash } from "node:crypto";
import { z } from "zod";
import { getApiUser } from "@/lib/report/api-auth";
import { getReport, ReportReadError, ReportShapeError } from "@/lib/report/get-report";
import { allowReport } from "@/lib/search-rate-limit";

const ROUTE = "GET /api/v1/apps/:appId/report";
// z.guid(): any 8-4-4-4-12 hex id, which is exactly what a Postgres uuid column accepts (z.uuid() also demands a version digit).
const appIdSchema = z.guid();

export async function GET(req: Request, context: { params: Promise<{ appId: string }> }) {
  const started = Date.now();
  // Which app is calling ("web", "mobile/1.0.0", ...). Only for logs, and anyone can set it, so never trust it.
  // Letters, digits and . / _ - only, so it can't fake other fields in the log line (spaces, quotes, newlines).
  const rawClient = (req.headers.get("x-shipwright-client") ?? "web").trim().slice(0, 40);
  const client = /^[\w./-]+$/.test(rawClient) ? rawClient : "web";
  const reply = (status: number, body: unknown, headers: Record<string, string> = {}) => {
    console.info(`[api/v1] route="${ROUTE}" status=${status} ms=${Date.now() - started} client=${client}`);
    return Response.json(body, { status, headers });
  };

  try {
    const user = await getApiUser(req);
    if (!user) return reply(401, { error: "sign_in_required" });

    const { appId } = await context.params;
    if (!appIdSchema.safeParse(appId).success) return reply(400, { error: "bad_app_id" });

    const limit = await allowReport(user.userId);
    if (!limit.ok) return reply(429, { error: "rate_limited" }, { "Retry-After": String(limit.retryAfterSeconds) });

    const report = await getReport(user.supabase, appId);
    if (!report) return reply(404, { error: "not_found" });

    const body = JSON.stringify(report);
    const etag = `"${createHash("sha1").update(body).digest("hex")}"`;
    const headers = { ETag: etag, "Cache-Control": "private, no-cache" };
    // A list of tags is allowed; "*" is not supported on purpose (we always have a current version).
    const sent = req.headers.get("if-none-match");
    if (sent !== null && sent.split(",").some((value) => value.trim().replace(/^W\//, "") === etag)) {
      console.info(`[api/v1] route="${ROUTE}" status=304 ms=${Date.now() - started} client=${client}`);
      return new Response(null, { status: 304, headers });
    }
    console.info(`[api/v1] route="${ROUTE}" status=200 ms=${Date.now() - started} client=${client}`);
    return new Response(body, { status: 200, headers: { ...headers, "Content-Type": "application/json" } });
  } catch (error) {
    // Anything unexpected still answers with our JSON shape, never Next's HTML error page. Log the class only: no message, no data.
    const known = error instanceof ReportShapeError || error instanceof ReportReadError;
    if (!known) console.error(`[api/v1] unexpected ${error instanceof Error ? error.name : "error"}`);
    return reply(500, { error: "report_unavailable" });
  }
}
