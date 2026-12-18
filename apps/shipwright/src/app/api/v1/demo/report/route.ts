// GET /api/v1/demo/report → the sample report. Public, no sign-in, and NO database call at all.
// The phone's Overview reads this today (Day 20); Day 26 moves it to the real, token-protected route.
import { createHash } from "node:crypto";
import { DEMO_REPORT } from "@repo/ai/shared";

// The sample never changes while the server runs, so its text and its ETag are made once.
const BODY = JSON.stringify(DEMO_REPORT);
const ETAG = `"${createHash("sha1").update(BODY).digest("hex")}"`;

// CORS is open on purpose HERE and only here: this is public sample data with no cookies or sign-in, and the Expo web preview of the
// phone app runs on another port. The real report route (/api/v1/apps/[appId]/report) has no CORS on purpose.
const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "x-shipwright-client, if-none-match",
  "Access-Control-Expose-Headers": "ETag, Retry-After",
} as const;

export function OPTIONS() {
  return new Response(null, { status: 204, headers: { ...CORS, "Access-Control-Allow-Methods": "GET, OPTIONS", "Access-Control-Max-Age": "86400" } });
}

export function GET(req: Request) {
  const headers = { ...CORS, ETag: ETAG, "Cache-Control": "public, s-maxage=300" };
  const sent = req.headers.get("if-none-match");
  // "W/" marks a weak copy: some proxies add it. The text matches, so it is the same report.
  if (sent !== null && sent.split(",").some((value) => value.trim().replace(/^W\//, "") === ETAG)) {
    return new Response(null, { status: 304, headers });
  }
  return new Response(BODY, { headers: { ...headers, "Content-Type": "application/json" } });
}
