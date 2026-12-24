// What the database's plan gates say, as typed errors and results (Day 21, part E). Pure: no server-only and no "@/" imports, so
// `node --test` loads it.
//
// server.gated_start_fix and server.gated_queue_scan check the app's plan BEFORE they make anything, and refuse with a SQLSTATE:
//   SWB01  the plan does not include this (fixes need a Fix Pack or Guardian; push / scheduled audits need Guardian)
//   SWB02  the audit limit is reached (free: 1 per 7 days; paid: 20 per day)
//   SWB03  a second live Guardian for one app   (comes from the webhook path, not from these two doors)
//   SWB04  an Expert payment that is not the quote (same)
// SWB01 and SWB02 are the person's plan, so the UI shows a paywall or a date. SWB03 and SWB04 are our problem: logged, and the person
// only sees a general message. Retrying changes none of them, so workflows treat SWB01 and SWB02 as "do not retry".

export type BillingOperation = "fix" | "audit";

export type NeedsPlanNeed = "fix_pack_or_guardian" | "guardian" | "fix_pack_paused";

export type NeedsPlanResult = { error: "needs_plan"; need: NeedsPlanNeed };
// `nextFreeAuditAt` is an ISO string from getAppBilling(...).audit.nextFreeAuditAt; null when there is no date (a paid app's daily limit).
export type AuditLimitResult = { error: "audit_limit"; nextFreeAuditAt: string | null };
export type BillingFailedResult = { error: "billing_failed" };

export const FIX_PACK_PAUSED_TEXT = "Your bank is reviewing this payment. Fixes are paused until it's settled.";

const NEEDS_PLAN_MESSAGE: Record<NeedsPlanNeed, string> = {
  fix_pack_or_guardian: "Fixes need a Fix Pack or Guardian for this app.",
  guardian: "This needs Guardian for this app.",
  fix_pack_paused: FIX_PACK_PAUSED_TEXT,
};

export class NeedsPlanError extends Error {
  need: NeedsPlanNeed;

  constructor(need: NeedsPlanNeed) {
    super(NEEDS_PLAN_MESSAGE[need]);
    this.name = "NeedsPlanError";
    this.need = need;
  }
}

export class AuditLimitError extends Error {
  constructor() {
    super("You have used the audits this plan allows for now.");
    this.name = "AuditLimitError";
  }
}

// SWB03 / SWB04: logged by the one place that made it; the person sees `GENERIC_BILLING_MESSAGE`.
export class BillingFailedError extends Error {
  code: string;

  constructor(code: string) {
    super("Something went wrong with billing.");
    this.name = "BillingFailedError";
    this.code = code;
  }
}

export const GENERIC_BILLING_MESSAGE = "We couldn't finish that because of a billing problem on our side. Nothing was changed. Please try again later.";

// A fix needs a paid plan; an audit is refused with SWB01 only when it is a push or scheduled one (Guardian).
const NEED_FOR: Record<BillingOperation, NeedsPlanNeed> = { fix: "fix_pack_or_guardian", audit: "guardian" };

// SQLSTATE -> typed error, or null when the code is not a billing code (the caller then uses its own mapping).
// Logs carry the code and the operation only, never text from the database.
export function billingErrorFor(operation: BillingOperation, code: string | undefined): Error | null {
  switch (code) {
    case "SWB01":
      return new NeedsPlanError(NEED_FOR[operation]);
    case "SWB02":
      return new AuditLimitError();
    case "SWB03":
    case "SWB04":
      console.error(`[billing] ${operation} refused by the database: code=${code}`);
      return new BillingFailedError(code);
    default:
      return null;
  }
}

// Retrying cannot change the plan or the limit, so a workflow must stop at once on these two.
export const isBillingBlock = (error: unknown): error is NeedsPlanError | AuditLimitError =>
  error instanceof NeedsPlanError || error instanceof AuditLimitError;

export const needsPlanResult = (error: NeedsPlanError): NeedsPlanResult => ({ error: "needs_plan", need: error.need });
export const auditLimitResult = (nextFreeAuditAt: string | null): AuditLimitResult => ({ error: "audit_limit", nextFreeAuditAt });
export const billingFailedResult = (): BillingFailedResult => ({ error: "billing_failed" });

// The EARLY plan check, from what getAppBilling read (only `fixesAllowed` is needed). It runs in the action before anything is spent
// (an AI-fix slot, a row, an event). null billing = "not your app or no such app": no answer here, the database gate decides.
// The database gate stays the real door; this only saves the work that would come before it.
export function needsPlanForFix(billing: { fixesAllowed: boolean; fixPackDisputed?: boolean } | null): NeedsPlanError | null {
  if (billing === null || billing.fixesAllowed) return null;
  return new NeedsPlanError(billing.fixPackDisputed ? "fix_pack_paused" : "fix_pack_or_guardian");
}
