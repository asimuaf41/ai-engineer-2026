// Fake data for the design preview at /design/report. Nothing here is real, and the real page never imports this file.
import { DEMO_REPORT, type ReportV1 } from "@repo/ai/shared";
import { AUDIT_FIXTURES } from "@/lib/audit/fixtures";
import type { HomeData } from "./home-types";

export const REPORT_FIXTURE_NAMES = ["problems", "problems-30", "first-audit", "never-audited", "first-running", "re-running", "all-good", "failed", "member", "no-index"] as const;
export type ReportFixtureName = (typeof REPORT_FIXTURE_NAMES)[number];
export const isReportFixtureName = (value: string | undefined): value is ReportFixtureName => REPORT_FIXTURE_NAMES.some((name) => name === value);

const APP = DEMO_REPORT.app;
const progress = AUDIT_FIXTURES.running.progress;
const running = { id: "00000000-0000-4000-8000-0000000000b1", status: "running" as const, progress: 40, startedAt: "2026-12-14T09:00:00.000Z" };

const base = (report: ReportV1, rest: Partial<HomeData> = {}): HomeData => ({ report, canFix: true, button: "ready", progress: null, activeScanId: null, failedAudit: null, ...rest });

const NONE: ReportV1 = { ...DEMO_REPORT, score: { now: null, previous: null, first: null }, lastAudit: null, activeAudit: null, trend: [], openTotal: 0, open: [], fixed: [] };

// 30 open problems, to check that the grid stays calm: 22 low (2 points) + 8 medium (6 points) = 92, so the score is 8.
function thirty(): ReportV1 {
  const open: ReportV1["open"] = Array.from({ length: 30 }, (_, index) => {
    const medium = index < 8;
    const areas = ["security", "rls", "performance", "ai_cost"] as const;
    return {
      id: `bulk-${index + 1}`,
      ruleId: `demo-bulk-${index + 1}`,
      area: areas[index % 4] ?? "security",
      severity: medium ? "medium" : "low",
      title: `Sample problem number ${index + 1}`,
      summary: "A short, plain-English sentence about what is wrong and why it matters.",
      filePath: `src/app/example/file-${index + 1}.ts`,
      line: index + 10,
      status: "open",
      detector: "rule",
      points: medium ? 6 : 2,
      isNew: index === 0,
      proof: "code_only",
      fix: null,
    };
  });
  return { ...DEMO_REPORT, app: APP, score: { now: 8, previous: 12, first: 8 }, openTotal: open.length, open };
}

export const REPORT_FIXTURES: Record<ReportFixtureName, HomeData> = {
  problems: base(DEMO_REPORT),
  "problems-30": base(thirty()),
  // One finished audit: no change to talk about, no trend line yet, and nothing fixed yet (so no "What Shipwright fixed" section).
  "first-audit": base({ ...DEMO_REPORT, score: { now: 80, previous: null, first: 80 }, trend: DEMO_REPORT.trend.slice(-1), fixed: [], lastAudit: DEMO_REPORT.lastAudit && { ...DEMO_REPORT.lastAudit, summary: DEMO_REPORT.lastAudit.summary && { ...DEMO_REPORT.lastAudit.summary, fixed: 0 } } }),
  "never-audited": base(NONE),
  "first-running": base({ ...NONE, activeAudit: running }, { button: "running", progress, activeScanId: running.id }),
  "re-running": base({ ...DEMO_REPORT, activeAudit: running }, { button: "running", progress, activeScanId: running.id }),
  "all-good": base({ ...DEMO_REPORT, score: { now: 100, previous: 80, first: 57 }, openTotal: 0, open: [], lastAudit: DEMO_REPORT.lastAudit && { ...DEMO_REPORT.lastAudit, summary: DEMO_REPORT.lastAudit.summary && { ...DEMO_REPORT.lastAudit.summary, open: { critical: 0, high: 0, medium: 0, low: 0 }, areas: { security: 0, rls: 0, performance: 0, aiCost: 0 }, proven: 0, new: 0, fixed: 3 } } }),
  failed: base(DEMO_REPORT, { failedAudit: { id: "00000000-0000-4000-8000-0000000000c1", canceled: false, reason: "The AI provider was not available. Nothing was lost: please run it again.", at: "2026-12-14T10:00:00.000Z" } }),
  member: base(DEMO_REPORT, { canFix: false, button: "hidden" }),
  // The code index could not be read (or there is none): "Run audit" is disabled, the report still shows.
  "no-index": base(DEMO_REPORT, { button: "no_index" }),
};
