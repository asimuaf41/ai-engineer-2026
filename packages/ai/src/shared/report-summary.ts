// The two small pieces of thinking about a report that the web dashboard AND the phone both need, so the words always match.
// Pure TypeScript, no clock, no React. Only a type import from ./report (erased at run time), so node --test can load this file alone.
import type { ReportV1 } from "./report";

// "+23" / "-4" / 0. null when there is nothing to compare with: never show a fake 0.
export function scoreDelta(score: ReportV1["score"]): number | null {
  if (score.now === null || score.previous === null) return null;
  return score.now - score.previous;
}

export type WhyRow = { id: string; title: string; points: number };
export type WhyNot100 = { gap: number; rows: WhyRow[]; moreCount: number; morePoints: number; otherPoints: number };

// "Why not 100?": the top 3 open problems by points. The rest are summed ("+2 more"). The database's weights make the open problems
// add up to the gap, so `otherPoints` is normally 0; it is only above 0 when the list was cut (50 shown) or the weights ever drift,
// and then we say so instead of letting the numbers lie.
export function whyNot100(report: Pick<ReportV1, "score" | "open">, top = 3): WhyNot100 | null {
  if (report.score.now === null) return null;
  const gap = 100 - report.score.now;
  if (gap <= 0) return null;
  const byPoints = [...report.open].sort((a, b) => b.points - a.points);
  const rows = byPoints.slice(0, top).map((item) => ({ id: item.id, title: item.title, points: item.points }));
  const rest = byPoints.slice(top);
  const listed = byPoints.reduce((total, item) => total + item.points, 0);
  return { gap, rows, moreCount: rest.length, morePoints: rest.reduce((total, item) => total + item.points, 0), otherPoints: Math.max(0, gap - listed) };
}

// ───────────── the trend ─────────────
export type TrendPoint = ReportV1["trend"][number];

const DAY_MS = 86_400_000;

// The trend as it is safe to show: oldest first, and without any audit whose date we can't read. The database sends it in order,
// but the contract only promises a string, and a wrong order or a bad date must never print "(today)" next to a real 3-week story.
export function cleanTrend(trend: readonly TrendPoint[]): TrendPoint[] {
  return trend.filter((point) => Number.isFinite(new Date(point.at).getTime())).sort((a, b) => new Date(a.at).getTime() - new Date(b.at).getTime());
}

export type TrendSummary = { from: number; to: number; spanWords: string };

// "57 → 80 since your first audit (3 weeks)". Needs two audits, otherwise the trend is not a trend yet (null).
// The span comes from the audits' own dates, not from "now", so a static page never goes stale.
export function trendSummary(raw: readonly TrendPoint[]): TrendSummary | null {
  const trend = cleanTrend(raw);
  const first = trend[0];
  const last = trend[trend.length - 1];
  if (!first || !last || trend.length < 2) return null;
  const days = Math.round((new Date(last.at).getTime() - new Date(first.at).getTime()) / DAY_MS);
  return { from: first.score, to: last.score, spanWords: spanWords(days) };
}

function spanWords(days: number): string {
  if (!Number.isFinite(days) || days < 1) return "today";
  if (days === 1) return "1 day";
  if (days < 14) return `${days} days`;
  const weeks = Math.round(days / 7);
  return weeks === 1 ? "1 week" : `${weeks} weeks`;
}
