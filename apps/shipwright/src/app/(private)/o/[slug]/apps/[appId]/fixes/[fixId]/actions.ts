"use server";

// The buttons on the review page. A Server Action is a public endpoint, so everything is checked again here: who the person is, their
// role in this workspace (the database checks it once more), and the input. Logs carry only error names.
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { approveFix, discardFix, FixChangedError, FixForbiddenError, FixOpeningError } from "@/lib/fix/db";
import { openFixPr, refreshPrState } from "@/lib/fix/github/open-pr";
import type { OpenPrResult } from "@/lib/fix/github/open-pr-core";
import type { DiscardResult, FixTarget, RefreshActionResult } from "@/lib/fix/view-model";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { allowPrRefresh } from "@/lib/search-rate-limit";
import { SLUG_PATTERN } from "@/lib/slug";

const Target = z.object({ slug: z.string().regex(SLUG_PATTERN), appId: z.uuid(), fixId: z.uuid() });
const Approval = Target.extend({ patchSha256: z.string().regex(/^[0-9a-f]{64}$/) });

const FAILED: DiscardResult = { ok: false, message: "This fix can't be discarded now. Refresh the page and check its status." };
const BAD_REQUEST = { ok: false, message: "Something is missing. Refresh the page and try again." } as const;

const isAdmin = (role: string) => (ADMIN_ROLES as readonly string[]).includes(role);
const logName = (what: string, error: unknown) => console.warn(`[fix] ${what}: ${error instanceof Error ? error.name : "unknown"}`);

function refreshPages(slug: string, appId: string, fixId: string): void {
  const base = `/o/${slug}/apps/${appId}`;
  revalidatePath(`${base}/audit`);
  revalidatePath(`${base}/fixes/${fixId}`);
}

export async function discardFixAction(slug: string, appId: string, fixId: string): Promise<DiscardResult> {
  const parsed = Target.safeParse({ slug, appId, fixId });
  if (!parsed.success) return FAILED;

  const { org, role, userId } = await requireOrg(parsed.data.slug);
  if (!isAdmin(role)) return { ok: false, message: new FixForbiddenError().message };

  try {
    await discardFix({ orgId: org.id, fixId: parsed.data.fixId, userId });
  } catch (error) {
    if (error instanceof FixForbiddenError || error instanceof FixOpeningError) return { ok: false, message: error.message };
    logName("could not discard a fix", error);
    return FAILED;
  }

  refreshPages(org.slug, parsed.data.appId, parsed.data.fixId);
  return { ok: true };
}

// "Approve and open pull request". `patchSha256` is the hash of the diff on the person's screen.
export async function approveAndOpenPr(input: FixTarget & { patchSha256: string }): Promise<OpenPrResult> {
  const parsed = Approval.safeParse(input);
  if (!parsed.success) return BAD_REQUEST;
  const { slug, appId, fixId, patchSha256 } = parsed.data;

  const { org, role, userId } = await requireOrg(slug);
  if (!isAdmin(role)) return { ok: false, message: new FixForbiddenError().message };
  // Day 21: Fix Pack gate

  try {
    await approveFix({ orgId: org.id, fixId, userId, patchSha256 });
  } catch (error) {
    refreshPages(org.slug, appId, fixId);
    if (error instanceof FixForbiddenError || error instanceof FixChangedError) return { ok: false, message: error.message };
    logName("could not approve a fix", error);
    return { ok: false, message: "This fix can't be approved now. Check its status and try again." };
  }

  const result = await openFixPr({ orgId: org.id, fixId });
  refreshPages(org.slug, appId, fixId);
  return result;
}

// "Open pull request": the retry for a fix that is already approved.
export async function openPr(input: FixTarget): Promise<OpenPrResult> {
  const parsed = Target.safeParse(input);
  if (!parsed.success) return BAD_REQUEST;
  const { slug, appId, fixId } = parsed.data;

  const { org, role } = await requireOrg(slug);
  if (!isAdmin(role)) return { ok: false, message: new FixForbiddenError().message };
  // Day 21: Fix Pack gate

  const result = await openFixPr({ orgId: org.id, fixId });
  refreshPages(org.slug, appId, fixId);
  return result;
}

// "Refresh": any member of the workspace may ask GitHub how the pull request is doing. It only reads there.
export async function refreshFixPr(input: FixTarget): Promise<RefreshActionResult> {
  const parsed = Target.safeParse(input);
  if (!parsed.success) return BAD_REQUEST;
  const { slug, appId, fixId } = parsed.data;

  const { org } = await requireOrg(slug);
  if (!(await allowPrRefresh(org.id, fixId)).ok) return { ok: false, message: "We just checked. Try again in a few seconds." };

  const result = await refreshPrState({ orgId: org.id, fixId });
  if (!result.ok) return { ok: false, message: result.message };
  refreshPages(org.slug, appId, fixId);
  return { ok: true };
}
