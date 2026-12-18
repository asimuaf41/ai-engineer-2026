// The thinking behind the "progress" parts of the report (trend card, fixed list), with no React and no database, so it is
// unit-tested with node --test. Nothing here reads the clock: the report page and the static sample page must print the same
// words on the server and in the browser, and a static page must not go stale.
import type { ReportV1 } from "@repo/ai/shared";
// The trend logic is shared with the phone (the words must match); re-exported here so the web code does not change.
export { cleanTrend, trendSummary } from "@repo/ai/shared/report-summary";
export type { TrendSummary } from "@repo/ai/shared/report-summary";

export type FixedItem = ReportV1["fixed"][number];
export type TrendPoint = ReportV1["trend"][number];

// A day printed the same way on the server and in the browser (fixed time zone): "14 Dec 2026".
const day = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
export const formatDay = (iso: string): string => {
  const date = new Date(iso);
  return Number.isNaN(date.getTime()) ? "" : day.format(date);
};

// "live" = we have the before AND the after, in words, and the re-check really did NOT reproduce the problem. An "inconclusive"
// re-check proves nothing, so it is "fixed in code" too: we never show half a story, or an "After" the check did not confirm.
export function fixedProof(fix: Pick<FixedItem, "before" | "after">): "live" | "code_only" {
  return fix.before?.summary && fix.after?.summary && fix.after.result === "not_reproduced" ? "live" : "code_only";
}

// The day to print for "Confirmed by the audit on <date>". null = we have no date, so the page says nothing about one (never invented).
export function confirmedOn(fix: Pick<FixedItem, "after" | "fixedAt">): string | null {
  const iso = fix.after?.at ?? fix.fixedAt;
  if (!iso) return null;
  return formatDay(iso) || null;
}

// A pull request link comes from the database as plain text. Only a real https address may become a link: a stored
// "javascript:..." (or anything odd) must never turn into something a person can click.
export function safeHref(url: string): string | null {
  try {
    const parsed = new URL(url);
    // https only, and never an address that carries a login ("https://name:password@host"): that is a classic link disguise.
    return parsed.protocol === "https:" && !parsed.username && !parsed.password ? parsed.toString() : null;
  } catch {
    return null;
  }
}

export const prLabel = (number: number | null): string => (number === null ? "Pull request" : `PR #${number}`);
