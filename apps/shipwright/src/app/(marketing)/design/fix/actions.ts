"use server";

// Harmless demo actions for the design preview. They never touch a database.
import type { ExpertResult, FixActionResult } from "@/lib/audit/view-model";
import type { OpenPrResult } from "@/lib/fix/github/open-pr-core";
import type { ApproveResult, DiscardResult, RefreshActionResult } from "@/lib/fix/view-model";
import { START_FAILED } from "@/lib/fix/view-model";

export async function demoDiscard(): Promise<DiscardResult> {
  return { ok: false, message: "This is a preview: nothing is discarded here." };
}

export async function demoRetry(): Promise<FixActionResult> {
  return { ok: false, error: "failed", message: "This is a preview: no fix is made here." };
}

export async function demoAskExpert(): Promise<ExpertResult> {
  return { ok: false, message: "This is a preview: nothing is sent here." };
}

export async function demoOpenPr(): Promise<OpenPrResult> {
  return { ok: false, message: "This is a preview: nothing is approved or opened here." };
}

// "Approve" in the preview: the job could not be started, so the page shows the Retry button.
export async function demoStartFailed(): Promise<ApproveResult> {
  return { ok: false, needs: "start", message: START_FAILED };
}

export async function demoRetryStart(): Promise<ApproveResult> {
  return { ok: false, needs: "start", message: START_FAILED };
}

export async function demoNeedsPermission(): Promise<OpenPrResult> {
  return { ok: false, needs: "permissions", url: "https://github.com/settings/installations/1", message: "Shipwright is not allowed to open pull requests yet. Allow it on GitHub, then try again." };
}

export async function demoRefresh(): Promise<RefreshActionResult> {
  return { ok: false, message: "This is a preview: GitHub is not asked here." };
}
