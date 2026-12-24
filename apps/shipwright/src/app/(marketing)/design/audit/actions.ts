"use server";

// Harmless demo actions for the design preview. They never touch a database or an AI provider: "Run audit" moves you to the
// "running" fake state, and Dismiss / Reopen only answer "ok" (the fake page does not change).
import { redirect } from "next/navigation";
import type { ExpertResult, FixActionResult, RecheckResult, StatusResult, StopResult } from "@/lib/audit/view-model";

export async function demoRun(): Promise<void> {
  redirect("/design/audit?state=running");
}

export async function demoStop(): Promise<StopResult> {
  return "stopped";
}

export async function demoSetStatus(): Promise<StatusResult> {
  return { ok: true };
}

export async function demoAskExpert(): Promise<ExpertResult> {
  return { ok: true };
}

export async function demoRecheck(): Promise<RecheckResult> {
  return { ok: false, message: "Try again in a minute" };
}

export async function demoMakeFix(): Promise<FixActionResult> {
  return { ok: false, error: "failed", message: "This is a preview: no fix is made here." };
}
