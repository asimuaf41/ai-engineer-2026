// The thinking behind the app home page, with no React and no database, so it is unit-tested with node --test.
// Everything here reads a ReportV1. The score is NEVER recomputed: it comes from the report (the database's own number).
import type { ReportV1 } from "@repo/ai/shared";
import { scoreDelta, whyNot100 } from "@repo/ai/shared/report-summary";
import type { ProofState } from "@/lib/audit/view-model";

// Shared with the phone (the words must match): they live in @repo/ai/shared, and are re-exported here so the web code does not change.
export { scoreDelta, whyNot100 };
export type { WhyNot100, WhyRow } from "@repo/ai/shared/report-summary";

export type OpenItem = ReportV1["open"][number];
export type Area = OpenItem["area"];

// The words on the filter chips (the founder's words, not the database's).
export const AREA_CHIPS: readonly { id: Area; label: string }[] = [
  { id: "security", label: "Security" },
  { id: "rls", label: "Database" },
  { id: "performance", label: "Speed" },
  { id: "ai_cost", label: "AI cost" },
];
export const AREA_IDS = ["security", "rls", "performance", "ai_cost"] as const;
export const AREA_PLAIN: Record<Area, string> = { security: "security", rls: "database", performance: "speed", ai_cost: "AI cost" };

// The colour of the band word ("Needs work"). Whole class names, so Tailwind can see them.
export const BAND_TEXT = { risky: "text-critical", needs_work: "text-high", ready: "text-success" } as const;

export type HomeState = "never_audited" | "first_running" | "re_running" | "all_good" | "problems";

// Which page the founder gets. "Last audit failed" is NOT a state of its own: it is a bar on top of one of these.
export function homeState(report: Pick<ReportV1, "score" | "activeAudit" | "openTotal">): HomeState {
  if (report.score.now === null) return report.activeAudit ? "first_running" : "never_audited";
  if (report.activeAudit) return "re_running";
  return report.openTotal === 0 ? "all_good" : "problems";
}

export function deltaWords(delta: number | null): string {
  if (delta === null) return "First audit";
  if (delta === 0) return "No change since last audit";
  return `${delta > 0 ? "Up" : "Down"} ${Math.abs(delta)} since last audit`;
}

// The sentence a screen reader hears for the ring.
export function scoreAlt(score: ReportV1["score"], bandLabel: string): string {
  if (score.now === null) return "Production score: not checked yet.";
  const delta = scoreDelta(score);
  const change = delta === null ? "first audit" : delta === 0 ? "no change since last audit" : `${delta > 0 ? "up" : "down"} ${Math.abs(delta)} since last audit`;
  return `Production score ${score.now} out of 100, ${bandLabel.toLowerCase()}, ${change}.`;
}

// The report says "inconclusive"; the badge from Day 17 says "couldn't check".
export function proofState(proof: OpenItem["proof"]): ProofState {
  return proof === "inconclusive" ? "couldnt_check" : proof;
}

export type Tiles = { newCount: number; fixedCount: number; openCount: number };
export function sinceTiles(report: Pick<ReportV1, "lastAudit" | "open" | "openTotal" | "fixed">): Tiles {
  const summary = report.lastAudit?.summary ?? null;
  return {
    newCount: summary ? summary.new : report.open.filter((item) => item.isNew).length,
    fixedCount: summary ? summary.fixed : report.fixed.length,
    openCount: report.openTotal,
  };
}

export function areaCounts(open: readonly Pick<OpenItem, "area">[]): Record<Area, number> {
  const counts: Record<Area, number> = { security: 0, rls: 0, performance: 0, ai_cost: 0 };
  for (const item of open) counts[item.area] += 1;
  return counts;
}

export function filterByArea<T extends Pick<OpenItem, "area">>(open: readonly T[], area: Area | null): T[] {
  return area === null ? [...open] : open.filter((item) => item.area === area);
}

// ONE button per card.
export type Cta =
  | { kind: "pr"; label: string; href: string } // a pull request is open: go and look at it
  | { kind: "fix_page"; label: string; fixId: string } // a fix is being made: the review page follows it
  | { kind: "fix"; label: string } // proven and you may fix: start the fix flow
  | { kind: "details"; label: string };
export function ctaFor(item: Pick<OpenItem, "status" | "fix">, canFix: boolean): Cta {
  if (item.status === "fixing" && item.fix) {
    if (item.fix.prUrl) return { kind: "pr", label: item.fix.prNumber ? `PR #${item.fix.prNumber} in review` : "PR in review", href: item.fix.prUrl };
    return { kind: "fix_page", label: "Fix in progress", fixId: item.fix.id };
  }
  if (item.status === "proven" && canFix) return { kind: "fix", label: "Fix it" };
  return { kind: "details", label: "See details" };
}

// Count the number up only when this score is NEW to this person: they have not seen this audit's score on this device yet.
// Unknown score, nothing to count from, or "reduce motion": show the final number at once.
export function shouldCountUp(input: { lastAuditId: string | null; seenAuditId: string | null; now: number | null; previous: number | null; reducedMotion: boolean }): boolean {
  if (input.reducedMotion || input.lastAuditId === null || input.now === null) return false;
  return input.seenAuditId !== input.lastAuditId && input.previous !== null && input.previous !== input.now;
}

// Layout animation costs a lot with many cards: only animate the move when few are on screen.
export const LAYOUT_MAX_CARDS = 24;
export const layoutAnimates = (visibleCards: number, reducedMotion: boolean): boolean => !reducedMotion && visibleCards <= LAYOUT_MAX_CARDS;
