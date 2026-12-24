// Fake data for the billing design preview (/design/billing). Nothing here is real; dates are fixed so screenshots do not drift.
// Pure data: the preview, the accessibility scan and the screenshots all read it.
import type { AppBilling } from "./billing.ts";
import type { ExpertRow } from "./view-model.ts";

const NEXT_FREE = "2026-12-29T09:00:00Z";
const FREE: AppBilling = { plan: "free", fixesAllowed: false, guardian: null, fixPack: null, audit: { blockedReason: "free_limit", nextFreeAuditAt: NEXT_FREE } };

export const PREVIEW_EXPERT_ROWS: ExpertRow[] = [
  { id: "e0000000-0000-4000-8000-000000000003", message: "Our sign-in lets any user read other people's notes. Can a senior developer fix it and add a test?", status: "quoted", quoteCents: 49900, quoteNote: "Fixes the notes policy, adds a test, and explains the change.", paidAt: null, createdAt: "2026-12-20T10:00:00Z" },
  { id: "e0000000-0000-4000-8000-000000000002", message: "Please check our Stripe webhook for mistakes.", status: "new", quoteCents: null, quoteNote: null, paidAt: null, createdAt: "2026-12-22T08:30:00Z" },
  { id: "e0000000-0000-4000-8000-000000000001", message: "Move our uploads to a private bucket.", status: "accepted", quoteCents: 25000, quoteNote: "Includes a migration for existing files.", paidAt: "2026-12-10T12:00:00Z", createdAt: "2026-12-08T09:00:00Z" },
];

// One Expert request in one state each (quoted, new, paid), for the state tests.
const [QUOTED, REQUESTED, PAID] = PREVIEW_EXPERT_ROWS as [ExpertRow, ExpertRow, ExpertRow];

export const BILLING_FIXTURE_NAMES = ["free", "confirming", "confirming-paid", "still-confirming", "fix-pack", "disputed", "guardian", "canceling", "past-due", "member", "expert-requested", "expert-quoted", "expert-paid", "loading"] as const;
export type BillingFixtureName = (typeof BILLING_FIXTURE_NAMES)[number];
export const isBillingFixtureName = (value: unknown): value is BillingFixtureName => BILLING_FIXTURE_NAMES.some((name) => name === value);

const GUARDIAN: AppBilling = { plan: "guardian", fixesAllowed: true, guardian: { status: "active", periodEnd: "2027-01-19T00:00:00Z", cancelAtPeriodEnd: false }, fixPack: null, audit: { blockedReason: null, nextFreeAuditAt: null } };

export const BILLING_FIXTURES: Record<Exclude<BillingFixtureName, "loading">, { billing: AppBilling; isAdmin: boolean; sessionId: string | null; expert?: ExpertRow[] }> = {
  free: { billing: FREE, isAdmin: true, sessionId: null },
  confirming: { billing: FREE, isAdmin: true, sessionId: "cs_test_previewwaiting0001" },
  "confirming-paid": { billing: FREE, isAdmin: true, sessionId: "cs_test_previewpaidok0001" },
  "still-confirming": { billing: FREE, isAdmin: true, sessionId: "cs_test_previewwaiting0002" },
  "fix-pack": { billing: { ...FREE, plan: "fix_pack", fixesAllowed: true, fixPack: { endsAt: "2027-01-18T00:00:00Z" }, audit: { blockedReason: null, nextFreeAuditAt: null } }, isAdmin: true, sessionId: null },
  disputed: { billing: { ...FREE, fixPackDisputed: true }, isAdmin: true, sessionId: null },
  guardian: { billing: GUARDIAN, isAdmin: true, sessionId: null },
  canceling: { billing: { ...GUARDIAN, guardian: { status: "active", periodEnd: "2027-01-19T00:00:00Z", cancelAtPeriodEnd: true } }, isAdmin: true, sessionId: null },
  "past-due": { billing: { ...GUARDIAN, guardian: { status: "past_due", periodEnd: "2027-01-19T00:00:00Z", cancelAtPeriodEnd: false } }, isAdmin: true, sessionId: null },
  member: { billing: FREE, isAdmin: false, sessionId: null },
  "expert-requested": { billing: FREE, isAdmin: true, sessionId: null, expert: [REQUESTED] },
  "expert-quoted": { billing: FREE, isAdmin: true, sessionId: null, expert: [QUOTED] },
  "expert-paid": { billing: FREE, isAdmin: true, sessionId: null, expert: [PAID] },
};

export const PREVIEW_APP = { slug: "acme-labs-x7k2", appId: "a0000000-0000-4000-8000-000000000001", name: "acme/vibe-notes" } as const;
