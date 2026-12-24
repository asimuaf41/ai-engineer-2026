"use server";

// Harmless demo actions for the design preview. They never touch a database or an AI provider.
import { redirect } from "next/navigation";
import type { FixActionResult, StopResult } from "@/lib/audit/view-model";

export async function demoRun(): Promise<void> {
  redirect("/design/report?state=first-running");
}

export async function demoStop(): Promise<StopResult> {
  return "stopped";
}

export async function demoMakeFix(): Promise<FixActionResult> {
  return { ok: false, error: "failed", message: "This is a preview: no fix is made here." };
}
