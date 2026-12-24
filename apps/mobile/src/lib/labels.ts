import type { Category, ReportV1, Severity } from "@repo/ai/shared";
import type { TriageStatus } from "@/lib/triage-types";

// Same words as the web dashboard. Copied here because the web labels live inside apps/shipwright.
export const CATEGORY_LABEL: Record<Category, string> = {
  security: "Security",
  database: "Database",
  payments: "Payments",
  performance: "Performance",
  "ai-cost": "AI cost",
};

export const SEVERITY_LABEL: Record<Severity, string> = {
  critical: "Critical",
  high: "High",
  medium: "Medium",
  low: "Low",
};

// "1 open issue", "3 open issues".
export function openIssuesText(count: number): string {
  return `${count} open ${count === 1 ? "issue" : "issues"}`;
}

export const STATUS_LABEL: Record<TriageStatus, string> = {
  open: "Open",
  fixed: "Fixed",
  snoozed: "Snoozed",
  dismissed: "Dismissed",
  escalated: "Escalated",
};

// The report's areas, in the same words as the web filter chips (Security, Database, Speed, AI cost).
export const AREA_LABEL: Record<ReportV1["open"][number]["area"], string> = {
  security: "Security",
  rls: "Database",
  performance: "Speed",
  ai_cost: "AI cost",
};

// Plan texts. Read-only: this app never sells anything, so none of them mention a price or a way to pay.
export const PLAN_MANAGED_TEXT = "Plans are managed in your Shipwright account.";
// Day 26+: shown on a locked Fix it button.
export const FIX_LOCKED_TEXT = "Fixes aren't included in this app's plan.";
