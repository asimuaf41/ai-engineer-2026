// What the billing page shows for one app, decided in one place (Day 21, part F). Pure: no React, no server code, so tests load it.
// The page, the preview and the tests all read this, so "which buttons does a member see?" has one answer.
import { AUDIT_LIMITS, FIX_PACK_DAYS } from "../pricing.ts";
import { FIX_PACK_PAUSED_TEXT } from "./errors.ts";
import type { AppBilling } from "./billing.ts";

export type BillingState = "free" | "fix_pack" | "fix_pack_disputed" | "guardian_active" | "guardian_canceling" | "past_due";

// A date is carried as an ISO string and drawn by <LocalDate> (the user's locale, after the page has loaded).
// `after` is what follows the date (for example ". You can resume in Manage billing.").
export type DatedLine = { text: string; dateIso: string | null; after?: string };

export type BillingFeature = { label: string; on: boolean; note?: string };

export type BillingView = {
  state: BillingState;
  // "Guardian · Active", "Free scan", "Fix Pack"
  title: string;
  // "renews Jan 19", "fixes unlocked until Jan 18", "ends Jan 19"; the date part is drawn by <LocalDate>.
  status: DatedLine;
  features: BillingFeature[];
  banner: { tone: "warning" | "info"; title: string; line: DatedLine } | null;
  // What can be bought on this app now. Both false for a member, and for an app that is already on Guardian.
  options: { fixPack: boolean; guardian: boolean };
  canManage: boolean; // the "Manage billing" button (admins, and only when there is a subscription to manage, also an unpaid one)
  // Members see this instead of the buy buttons.
  memberNote: string | null;
  nextAudit: DatedLine;
};

export function billingState(billing: AppBilling): BillingState {
  if (billing.guardian) {
    if (billing.guardian.status === "past_due") return "past_due";
    return billing.guardian.cancelAtPeriodEnd ? "guardian_canceling" : "guardian_active";
  }
  if (billing.fixPack) return "fix_pack";
  return billing.fixPackDisputed ? "fix_pack_disputed" : "free";
}

const nextAuditLine = (billing: AppBilling): DatedLine => {
  const { blockedReason, nextFreeAuditAt } = billing.audit;
  if (blockedReason === "free_limit" && nextFreeAuditAt) return { text: "Next free audit", dateIso: nextFreeAuditAt };
  if (blockedReason === "daily_limit") return { text: "You've used today's audits. Try again tomorrow.", dateIso: null };
  return { text: "You can run an audit now.", dateIso: null };
};

export function billingView(billing: AppBilling, isAdmin: boolean): BillingView {
  const state = billingState(billing);
  const paid = state !== "free" && state !== "fix_pack_disputed";
  const guardian = state === "guardian_active" || state === "guardian_canceling" || state === "past_due";
  const periodEnd = billing.guardian?.periodEnd ?? null;
  const packEnd = billing.fixPack?.endsAt ?? null;

  const auditNote = paid ? `${AUDIT_LIMITS.paidPerDay} audits a day` : `1 audit every ${AUDIT_LIMITS.freeEveryDays} days`;
  const features: BillingFeature[] = [
    { label: "Fix pull requests", on: billing.fixesAllowed },
    { label: auditNote, on: true },
    { label: "Audit on every push", on: guardian && state !== "past_due", note: guardian ? "coming soon" : "Guardian" },
  ];

  const titles: Record<BillingState, string> = {
    free: "Free scan",
    fix_pack: "Fix Pack",
    fix_pack_disputed: "Fix Pack · Paused",
    guardian_active: "Guardian · Active",
    guardian_canceling: "Guardian · Ending",
    past_due: "Guardian · Payment failed",
  };
  const statuses: Record<BillingState, DatedLine> = {
    free: { text: "Fixes are locked", dateIso: null },
    fix_pack: { text: "Fixes unlocked until", dateIso: packEnd },
    fix_pack_disputed: { text: "Fixes are paused", dateIso: null },
    guardian_active: { text: "Renews", dateIso: periodEnd },
    guardian_canceling: { text: "Ends", dateIso: periodEnd },
    past_due: { text: "Stripe is retrying your card. Fixes stay on for now.", dateIso: null },
  };
  const banners: Record<BillingState, BillingView["banner"]> = {
    free: null,
    fix_pack: null,
    fix_pack_disputed: { tone: "warning", title: "Your Fix Pack is paused", line: { text: FIX_PACK_PAUSED_TEXT, dateIso: null } },
    guardian_active: null,
    guardian_canceling: { tone: "info", title: "Guardian is ending", line: { text: "Ends", dateIso: periodEnd, after: ". You can resume in Manage billing." } },
    past_due: { tone: "warning", title: "Your payment failed", line: { text: "Update your card to keep Guardian.", dateIso: null } },
  };

  return {
    state,
    title: titles[state],
    status: statuses[state],
    features,
    banner: banners[state],
    options: isAdmin ? { fixPack: state === "free", guardian: !guardian } : { fixPack: false, guardian: false },
    canManage: isAdmin && (guardian || billing.unpaid === true),
    memberNote: isAdmin ? null : "Ask an admin to upgrade.",
    nextAudit: nextAuditLine(billing),
  };
}

// How long a Fix Pack lasts, for the paywall words. Kept next to the view so the page and the sheet say the same thing.
export const FIX_PACK_LENGTH_TEXT = `${FIX_PACK_DAYS} days`;

// ───────────── Hire a senior dev ─────────────

export type ExpertRow = {
  id: string;
  message: string;
  status: "new" | "quoted" | "accepted" | "done" | "declined";
  quoteCents: number | null;
  quoteNote: string | null;
  paidAt: string | null;
  createdAt: string;
};

// A quote can be paid only while it is quoted, has an amount and is not paid yet. (The server checks all of it again at checkout.)
export const canPayExpert = (row: ExpertRow): boolean => row.status === "quoted" && row.quoteCents !== null && row.paidAt === null;

// The first words of what the person wrote, for the list.
export const messagePreview = (message: string, max = 120): string => (message.length > max ? `${message.slice(0, max).trimEnd()}…` : message);
