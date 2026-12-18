// The founder report, version 1. ONE shape for the web dashboard and the phone: the API (/api/v1) sends it,
// both apps parse it. Pure TypeScript + zod only (a hook enforces this), because the phone bundles this file.
//
// The schema is NOT strict on purpose: unknown keys are dropped, so the server can add fields to v1 without
// breaking an app that is already installed. Dates are ISO strings. Areas use the Day 16 ids in open/fixed
// (security, rls, performance, ai_cost); only the key inside lastAudit.summary.areas is `aiCost`.
// Not in the contract: before/after DATA blobs, file contents, costs, anything server-only.
import { z } from "zod";
import { DEMO_ISSUES } from "./demo-issues";

const severity = z.enum(["critical", "high", "medium", "low"]);
const area = z.enum(["security", "rls", "performance", "ai_cost"]);
const isoDate = z.string().min(1);
const score = z.number().int().min(0).max(100);

const auditSummary = z.object({
  open: z.object({ critical: z.number().int(), high: z.number().int(), medium: z.number().int(), low: z.number().int() }),
  areas: z.object({
    security: z.number().int(),
    rls: z.number().int(),
    performance: z.number().int(),
    aiCost: z.number().int(),
  }),
  proven: z.number().int(),
  new: z.number().int(),
  fixed: z.number().int(),
});

export const ReportV1 = z.object({
  v: z.literal(1),
  app: z.object({
    id: z.string(),
    name: z.string(),
    repo: z.string().nullable(),
    site: z.string().nullable(),
  }),
  score: z.object({ now: score.nullable(), previous: score.nullable(), first: score.nullable() }),
  lastAudit: z
    .object({
      id: z.string(),
      finishedAt: isoDate,
      trigger: z.string(),
      commitSha: z.string().nullable(),
      summary: auditSummary.nullable(),
    })
    .nullable(),
  activeAudit: z
    .object({
      id: z.string(),
      status: z.enum(["queued", "running"]),
      progress: z.number().min(0).max(100),
      startedAt: isoDate,
    })
    .nullable(),
  trend: z.array(z.object({ scanId: z.string(), score, at: isoDate })),
  openTotal: z.number().int().min(0),
  open: z.array(
    z.object({
      id: z.string(),
      ruleId: z.string(),
      area,
      severity,
      title: z.string(),
      summary: z.string(),
      filePath: z.string().nullable(),
      line: z.number().int().nullable(),
      status: z.enum(["open", "proven", "fixing"]),
      detector: z.string(),
      points: z.number().int(),
      isNew: z.boolean(),
      proof: z.enum(["proven", "not_reproduced", "inconclusive", "code_only"]),
      fix: z
        .object({
          id: z.string(),
          status: z.string(),
          prUrl: z.string().nullable(),
          prNumber: z.number().int().nullable(),
        })
        .nullable(),
    }),
  ),
  fixed: z.array(
    z.object({
      id: z.string(),
      area,
      severity,
      title: z.string(),
      fixedAt: isoDate.nullable(),
      points: z.number().int(),
      before: z.object({ checkId: z.string().nullable(), summary: z.string().nullable(), at: isoDate.nullable() }).nullable(),
      after: z
        .object({ checkId: z.string().nullable(), result: z.string().nullable(), summary: z.string().nullable(), at: isoDate.nullable() })
        .nullable(),
      pr: z.object({ number: z.number().int().nullable(), url: z.string(), mergedAt: isoDate.nullable() }).nullable(),
    }),
  ),
});

export type ReportV1 = z.infer<typeof ReportV1>;

// How to talk about a score. null = no audit has finished yet.
export type ScoreBand = "unknown" | "risky" | "needs_work" | "ready";

export function scoreBand(value: number | null | undefined): ScoreBand {
  if (value === null || value === undefined) return "unknown";
  if (value < 50) return "risky";
  if (value < 85) return "needs_work";
  return "ready";
}

export const SCORE_BAND_LABEL: Record<ScoreBand, string> = {
  unknown: "Not checked yet",
  risky: "Risky",
  needs_work: "Needs work",
  ready: "Ready",
};

// ───────────── demo ─────────────
// A believable report for /sample-report and the phone's demo mode. Built from DEMO_ISSUES; fixed dates (no randomness),
// so every device shows the same story. Weights are the same as the database: critical 25, high 12, medium 6, low 2.
const POINTS = { critical: 25, high: 12, medium: 6, low: 2 } as const;
const AREA_OF = {
  security: "security",
  database: "rls",
  payments: "security",
  performance: "performance",
  "ai-cost": "ai_cost",
} as const;

const DEMO_NOW = "2026-12-14T09:30:00.000Z";
const DEMO_REPO = "shipwright-demo/vibe-notes";

// Three open problems whose points add up to the gap to 100 (12 + 6 + 2 = 20, score 80), because the dashboard promises
// "these add up to what is missing". The Stripe webhook is the worst one and is proven live; the AI one appeared in the last audit.
const DEMO_OPEN_IDS = ["stripe-webhook", "ai-keystroke", "hero-image"];
const demoOpen: ReportV1["open"] = DEMO_ISSUES.filter((issue) => DEMO_OPEN_IDS.includes(issue.id)).map((issue) => ({
  id: issue.id,
  ruleId: `demo-${issue.id}`,
  area: AREA_OF[issue.category],
  severity: issue.severity,
  title: issue.title,
  summary: issue.summary,
  filePath: issue.file,
  line: null,
  status: issue.id === "stripe-webhook" ? "proven" : "open",
  detector: "rule",
  points: POINTS[issue.severity],
  isNew: issue.id === "ai-keystroke",
  proof: issue.id === "stripe-webhook" ? "proven" : "code_only",
  fix: null,
}));

function openCount(severityName: keyof typeof POINTS): number {
  return demoOpen.filter((item) => item.severity === severityName).length;
}
function areaCount(areaName: (typeof area)["options"][number]): number {
  return demoOpen.filter((item) => item.area === areaName).length;
}

export const DEMO_REPORT: ReportV1 = {
  v: 1,
  app: { id: "00000000-0000-4000-8000-000000000001", name: "Vibe Notes", repo: DEMO_REPO, site: "https://vibe-notes.example.com" },
  score: { now: 80, previous: 74, first: 57 },
  lastAudit: {
    id: "demo-scan-6",
    finishedAt: DEMO_NOW,
    trigger: "manual",
    commitSha: "9f3fa32c1d0e4b7a8c5d6e7f8091a2b3c4d5e6f7",
    summary: {
      open: { critical: openCount("critical"), high: openCount("high"), medium: openCount("medium"), low: openCount("low") },
      areas: { security: areaCount("security"), rls: areaCount("rls"), performance: areaCount("performance"), aiCost: areaCount("ai_cost") },
      proven: demoOpen.filter((item) => item.status === "proven").length,
      new: demoOpen.filter((item) => item.isNew).length,
      fixed: 2,
    },
  },
  activeAudit: null,
  // Six audits over three weeks, oldest first.
  trend: [
    { scanId: "demo-scan-1", score: 57, at: "2026-11-23T10:00:00.000Z" },
    { scanId: "demo-scan-2", score: 61, at: "2026-11-27T10:00:00.000Z" },
    { scanId: "demo-scan-3", score: 66, at: "2026-12-01T10:00:00.000Z" },
    { scanId: "demo-scan-4", score: 70, at: "2026-12-05T10:00:00.000Z" },
    { scanId: "demo-scan-5", score: 74, at: "2026-12-09T10:00:00.000Z" },
    { scanId: "demo-scan-6", score: 80, at: DEMO_NOW },
  ],
  openTotal: demoOpen.length,
  open: demoOpen,
  fixed: [
    {
      id: "demo-fixed-profiles",
      area: "rls",
      severity: "critical",
      title: "“profiles” table can be read by anyone",
      fixedAt: "2026-12-09T10:00:00.000Z",
      points: POINTS.critical,
      before: { checkId: "rls-count-rows", summary: "A stranger could count 1,240 rows in profiles", at: "2026-11-23T10:00:00.000Z" },
      after: { checkId: "rls-count-rows", result: "not_reproduced", summary: "A stranger sees 0 rows in profiles", at: "2026-12-09T10:00:00.000Z" },
      pr: { number: 12, url: `https://github.com/${DEMO_REPO}/pull/12`, mergedAt: "2026-12-08T16:20:00.000Z" },
    },
    {
      id: "demo-fixed-orders-index",
      area: "performance",
      severity: "medium",
      title: "Missing index on orders.user_id",
      fixedAt: "2026-12-05T10:00:00.000Z",
      points: POINTS.medium,
      before: null,
      after: null,
      pr: { number: 9, url: `https://github.com/${DEMO_REPO}/pull/9`, mergedAt: "2026-12-04T11:05:00.000Z" },
    },
  ],
};
