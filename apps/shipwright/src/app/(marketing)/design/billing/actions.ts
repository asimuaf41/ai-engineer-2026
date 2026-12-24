"use server";

// Harmless demo actions for the billing preview. They never touch Stripe or a database.
import type { FixActionResult } from "@/lib/audit/view-model";
import type { CheckoutResult } from "@/lib/billing/checkout-core";
import type { ConfirmResult } from "@/lib/billing/confirm";
import type { ExpertRequestResult } from "@/lib/billing/expert";
import type { PortalResult } from "@/lib/billing/portal";

export async function demoCheckout(): Promise<CheckoutResult> {
  return { error: "payment_unavailable" };
}

export async function demoConfirm(_slug: string, _appId: string, sessionId: string): Promise<ConfirmResult> {
  // "...paidok..." plays the happy path; every other preview session stays "waiting".
  return sessionId.includes("paidok") ? { state: "confirmed", plan: "guardian" } : { state: "waiting", plan: "free" };
}

export async function demoPortal(): Promise<PortalResult> {
  return { error: "portal_not_configured" };
}

export async function demoRequestExpert(): Promise<ExpertRequestResult> {
  return { ok: false, message: "This is a preview: nothing is sent here." };
}

// "Fix it" on an app with no plan: the answer that opens the paywall.
export async function demoNeedsPlan(): Promise<FixActionResult> {
  return { ok: false, error: "needs_plan", need: "fix_pack_or_guardian", message: "Fixes need a Fix Pack or Guardian for this app." };
}
