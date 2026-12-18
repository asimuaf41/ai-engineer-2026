// Asks the report API for the report and turns every possible outcome into one of five plain answers. Pure: no React Native, no
// Expo, no cache (so it can be tested with a fake fetch). `lib/report.ts` adds the address, the client name and the memory.
// Nothing here logs or returns the address, the response text or an error message: the screen only ever shows our own words.
import { ReportV1 } from "@repo/ai/shared";

export type ReportResult =
  | { kind: "ok"; report: ReportV1; etag: string | null }
  | { kind: "not_modified" } // 304: the report you already have is still the latest
  | { kind: "update_app" } // the server answered, but in a shape this app version does not know
  | { kind: "offline" } // no network, too slow, or a server problem: nothing useful came back
  | { kind: "busy"; retryAfter: number }; // 429: too many requests, wait this many seconds

export const REPORT_TIMEOUT_MS = 10_000;
const RETRY_DEFAULT_S = 30;
const RETRY_MIN_S = 1;
const RETRY_MAX_S = 120;

// "Retry-After: 12" means 12 seconds. A date, a word or nothing at all means we don't know: use 30. Never wait 0 and never wait forever.
export function parseRetryAfter(value: string | null): number {
  if (value === null || value.trim() === "") return RETRY_DEFAULT_S;
  const seconds = Number(value);
  if (!Number.isFinite(seconds)) return RETRY_DEFAULT_S;
  return Math.min(RETRY_MAX_S, Math.max(RETRY_MIN_S, Math.ceil(seconds)));
}

type Options = {
  url: string;
  client: string; // x-shipwright-client: which app is asking (Day 26 adds the Authorization header next to it)
  etag?: string | null; // the ETag of the report we already have; sent as If-None-Match
  signal?: AbortSignal; // the caller's own cancel (the screen was left)
  timeoutMs?: number;
  fetchImpl?: typeof fetch; // for tests
};

export async function requestReport({ url, client, etag, signal, timeoutMs = REPORT_TIMEOUT_MS, fetchImpl }: Options): Promise<ReportResult> {
  const controller = new AbortController();
  const stop = () => controller.abort();
  const timer = setTimeout(stop, timeoutMs);
  signal?.addEventListener("abort", stop);
  if (signal?.aborted) stop();
  try {
    const headers: Record<string, string> = { "x-shipwright-client": client, Accept: "application/json" };
    if (etag) headers["If-None-Match"] = etag;
    const response = await (fetchImpl ?? fetch)(url, { headers, signal: controller.signal });

    if (response.status === 304) return { kind: "not_modified" };
    if (response.status === 429) return { kind: "busy", retryAfter: parseRetryAfter(response.headers.get("retry-after")) };
    if (!response.ok) return { kind: "offline" };

    let json: unknown;
    try {
      json = await response.json();
    } catch {
      // Not JSON at all (a hotel Wi-Fi page, a broken proxy): that is a bad connection, not an old app.
      return { kind: "offline" };
    }
    const parsed = ReportV1.safeParse(json);
    return parsed.success ? { kind: "ok", report: parsed.data, etag: response.headers.get("etag") } : { kind: "update_app" };
  } catch {
    // No network, a timeout, or the screen was left: all "offline" to the caller (a left screen ignores the answer anyway).
    return { kind: "offline" };
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener("abort", stop);
  }
}
