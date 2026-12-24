// What the weekly digest SAYS, with no database, no email and no clock of its own (the caller passes "now"), so every state of the
// email is unit-tested. The email is a screen: each app is one of a few clear states, and an unknown score is words, never a 0.
import type { ReportV1 } from "@repo/ai/shared";
import { cleanTrend } from "@repo/ai/shared/report-summary";

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;
export const MAX_APPS = 5;

// One app of the org, as the server loaded it: the report, null (gone or not readable) or "failed" (the read threw).
export type DigestInput = { id: string; name: string; href: string; report: ReportV1 | null | "failed" };

export type ScoreChange = { kind: "first" } | { kind: "delta"; delta: number };
export type DigestProblem = { title: string; severity: string; points: number };

export type DigestLine =
  | { kind: "failed"; name: string; href: string }
  | { kind: "never"; name: string; href: string; running: boolean }
  | {
      kind: "scored";
      name: string;
      href: string;
      now: number;
      band: string;
      change: ScoreChange;
      fixed: DigestProblem[];
      worst: DigestProblem | null;
      openTotal: number;
      running: boolean;
    };

export type Digest = { subject: string; headline: string; lines: DigestLine[]; moreApps: number };

// The score a week ago: the newest audit that finished at least 7 days before now. None = this is the first week we can compare.
export function scoreWeekAgo(report: ReportV1, now: Date): number | null {
  const cutoff = now.getTime() - WEEK_MS;
  const before = cleanTrend(report.trend).filter((point) => new Date(point.at).getTime() <= cutoff);
  return before.at(-1)?.score ?? null;
}

// Problems Shipwright fixed in the last 7 days (a re-scan said "fixed"; a fix without a date is not claimed for this week).
export function fixedThisWeek(report: ReportV1, now: Date): DigestProblem[] {
  const end = now.getTime();
  const start = end - WEEK_MS;
  return report.fixed
    .filter((fix) => {
      const at = fix.fixedAt ? new Date(fix.fixedAt).getTime() : Number.NaN;
      return Number.isFinite(at) && at > start && at <= end;
    })
    .map((fix) => ({ title: fix.title, severity: fix.severity, points: fix.points }));
}

export function lineFor(app: DigestInput, now: Date, bandLabel: (score: number) => string): DigestLine {
  const { name, href, report } = app;
  if (report === null || report === "failed") return { kind: "failed", name, href };
  const running = report.activeAudit !== null;
  const score = report.score.now;
  if (score === null) return { kind: "never", name, href, running };
  const weekAgo = scoreWeekAgo(report, now);
  const worst = report.open[0];
  return {
    kind: "scored",
    name,
    href,
    now: score,
    band: bandLabel(score),
    change: weekAgo === null ? { kind: "first" } : { kind: "delta", delta: score - weekAgo },
    fixed: fixedThisWeek(report, now),
    worst: worst ? { title: worst.title, severity: worst.severity, points: worst.points } : null,
    openTotal: report.openTotal,
    running,
  };
}

// "▲ +6 this week" / "▼ −4 this week" / "No change this week" / "First week, no comparison yet". Words, not only an arrow or a colour.
export function changeWords(change: ScoreChange): string {
  if (change.kind === "first") return "First week, no comparison yet";
  if (change.delta > 0) return `▲ up ${change.delta} this week`;
  if (change.delta < 0) return `▼ down ${Math.abs(change.delta)} this week`;
  return "No change this week";
}

// The 5-second line: "Vibe Notes is 80/100, up 6 this week. Shipwright fixed 1 problem. Worst open one: Stripe webhook is not signed."
export function headlineFor(line: DigestLine): string {
  if (line.kind === "failed") return `We couldn't load this week's numbers for ${line.name}.`;
  if (line.kind === "never") return line.running ? `${line.name}: the first audit is running.` : `${line.name} is not checked yet.`;
  const parts = [`${line.name} is ${line.now}/100`];
  if (line.change.kind === "delta") {
    const { delta } = line.change;
    parts[0] += delta > 0 ? `, up ${delta} this week.` : delta < 0 ? `, down ${-delta} this week.` : `, no change this week.`;
  } else {
    parts[0] += ".";
  }
  if (line.fixed.length > 0) parts.push(`Shipwright fixed ${line.fixed.length} ${line.fixed.length === 1 ? "problem" : "problems"}.`);
  parts.push(line.worst ? `Worst open one: ${line.worst.title}.` : "No open problems. Nice work.");
  return parts.join(" ");
}

function subjectFor(lines: DigestLine[], total: number): string {
  const first = lines[0];
  if (!first) return "Your weekly Shipwright report";
  const lead =
    first.kind === "scored"
      ? `${first.name}: ${first.now}/100${first.change.kind === "delta" && first.change.delta !== 0 ? ` (${first.change.delta > 0 ? "+" : "−"}${Math.abs(first.change.delta)})` : ""}`
      : `${first.name}: ${first.kind === "never" ? "not checked yet" : "your weekly report"}`;
  const when = first.kind === "scored" ? " this week" : "";
  return total > 1 ? `${lead} and ${total - 1} more ${total - 1 === 1 ? "app" : "apps"}${when}` : `${lead}${when}`;
}

// The whole digest for one org, or null when there is nothing to say (no apps): then no email is sent.
// Apps keep the order the caller gives (oldest first); only the first 5 get a section, the rest are "+N more" with the dashboard link.
export function buildDigest(apps: readonly DigestInput[], now: Date, bandLabel: (score: number) => string): Digest | null {
  if (apps.length === 0) return null;
  const lines = apps.slice(0, MAX_APPS).map((app) => lineFor(app, now, bandLabel));
  const first = lines[0];
  if (!first) return null;
  return { subject: subjectFor(lines, apps.length), headline: headlineFor(first), lines, moreApps: Math.max(0, apps.length - MAX_APPS) };
}
