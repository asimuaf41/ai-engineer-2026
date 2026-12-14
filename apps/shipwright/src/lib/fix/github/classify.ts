// What the open-pr workflow does after a GitHub error (Day 19, part 4). Pure: it only looks at the shape of the error
// (Octokit's RequestError has .status and .response.headers), so the plain Node test runner can check it.
// The result carries a status number and a number of seconds, never a message, a token or a header value.
export type PrFailure =
  | { action: "fatal"; status: number } // 401, 404: the app lost access to the repo. Retrying cannot help.
  | { action: "wait"; seconds: number } // 403 or 429 with a retry-after: GitHub says when to come back
  | { action: "retry"; status?: number }; // 5xx, a timeout, a network error, anything we don't know: try again

export const MAX_PR_WAIT_S = 120; // a longer wait would hold the repo's only PR slot
export const DEFAULT_PR_WAIT_S = 30; // a rate limit without a retry-after header

const statusOf = (error: unknown): number | undefined =>
  typeof error === "object" && error !== null && "status" in error && typeof error.status === "number" ? error.status : undefined;

function headerOf(error: unknown, name: string): string | undefined {
  if (typeof error !== "object" || error === null || !("response" in error)) return undefined;
  const headers = (error.response as { headers?: Record<string, unknown> } | undefined)?.headers;
  const value = headers?.[name];
  return typeof value === "string" || typeof value === "number" ? String(value) : undefined;
}

export function classifyPrFailure(error: unknown): PrFailure {
  const status = statusOf(error);
  if (status === 401 || status === 404) return { action: "fatal", status };
  if (status === 429 || status === 403) {
    const raw = Number(headerOf(error, "retry-after"));
    if (Number.isFinite(raw) && raw > 0) return { action: "wait", seconds: Math.min(MAX_PR_WAIT_S, Math.ceil(raw)) };
    // A 429 with no header is still a rate limit. A 403 with no header is a permission problem (openPrWith handles that one itself).
    if (status === 429) return { action: "wait", seconds: DEFAULT_PR_WAIT_S };
  }
  return { action: "retry", ...(status === undefined ? {} : { status }) };
}
