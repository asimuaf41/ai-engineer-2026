"use server";

// "Make a fix" (free template) and "Suggest a fix (AI)" on a finding: one action, and the SERVER decides which of the two it is. A Server Action is a public endpoint, so everything is checked here again, whatever the page showed:
// the person must be an OWNER or ADMIN of this workspace (the database checks the role once more), and makeFix reads the finding with
// the workspace in the filter. Success sends the person to the review page (also when a fix is already active: that one is shown).
// A refusal answers with a plain sentence. The fix itself is made by the `make-fix` workflow (Day 19, part 4), so a crash or a deploy
// never loses it: this action only makes the row, sends the event and goes to the review page, which follows the progress.
// Logs carry only error names, never code.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import type { FixActionResult } from "@/lib/audit/view-model";
import { fixRequested } from "@/inngest/events";
import { inngest } from "@/inngest/client";
import { failFix, FixAlreadyActiveError, FixForbiddenError } from "@/lib/fix/db";
import { FixNotAvailableError, prepareFix, type PreparedFix } from "@/lib/fix/make-fix";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { SLUG_PATTERN } from "@/lib/slug";

const Input = z.object({ slug: z.string().regex(SLUG_PATTERN), findingId: z.uuid() });

const FAILED: FixActionResult = { ok: false, message: "We couldn't make this fix. Nothing was changed. Please try again." };

export async function makeFixAction(slug: string, findingId: string): Promise<FixActionResult> {
  const parsed = Input.safeParse({ slug, findingId });
  if (!parsed.success) return FAILED;

  // Not a member: a plain 404, like every other page of the workspace.
  const { org, role, userId } = await requireOrg(parsed.data.slug);
  if (!(ADMIN_ROLES as readonly string[]).includes(role)) return { ok: false, message: new FixForbiddenError().message };

  let made: PreparedFix;
  try {
    made = await prepareFix({ orgId: org.id, findingId: parsed.data.findingId, userId });
  } catch (error) {
    // These three carry a sentence written for a person. Anything else gets the general one.
    if (error instanceof FixNotAvailableError || error instanceof FixForbiddenError || error instanceof FixAlreadyActiveError) {
      return { ok: false, message: error.message };
    }
    console.warn(`[fix] could not make a fix: ${error instanceof Error ? error.name : "unknown"}`);
    return FAILED;
  }

  // A fix that was already active is shown as it is: it has its own job.
  if (!made.existing) {
    try {
      // The id makes a second click (or a retry) the same event: Inngest drops duplicates for 24 hours.
      await inngest.send(fixRequested.create({ orgId: org.id, appId: made.appId, fixId: made.fixId }, { id: `fix-${made.fixId}` }));
    } catch (error) {
      console.error(`[fix] could not send the event: ${error instanceof Error ? error.name : "unknown"} fix=${made.fixId.slice(0, 8)}`);
      // Close the row, so the finding is not blocked by a fix nobody is making. The person can press the button again.
      await failFix({ orgId: org.id, fixId: made.fixId, error: "We couldn't start the fix. Please try again." }).catch((inner: unknown) =>
        console.warn(`[fix] could not mark the fix failed: ${inner instanceof Error ? inner.name : "unknown"}`),
      );
    }
  }

  revalidatePath(`/o/${org.slug}/apps/${made.appId}/audit`);
  redirect(`/o/${org.slug}/apps/${made.appId}/fixes/${made.fixId}`); // outside the try: redirect works by throwing
}
