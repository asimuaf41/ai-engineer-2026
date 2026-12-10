"use server";

// "Make a fix" (free template) and "Suggest a fix (AI)" on a finding: one action, and the SERVER decides which of the two it is. A Server Action is a public endpoint, so everything is checked here again, whatever the page showed:
// the person must be an OWNER or ADMIN of this workspace (the database checks the role once more), and makeFix reads the finding with
// the workspace in the filter. Success sends the person to the review page (also when a fix is already active: that one is shown).
// A refusal answers with a plain sentence. An AI fix can take 2 minutes, so it runs after the response and the review page follows it.
// Logs carry only error names, never code.
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { after } from "next/server";
import { z } from "zod";
import type { FixActionResult } from "@/lib/audit/view-model";
import { FixAlreadyActiveError, FixForbiddenError } from "@/lib/fix/db";
import { beginFix, FixNotAvailableError, type MakeFixResult } from "@/lib/fix/make-fix";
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

  let made: MakeFixResult;
  try {
    const begun = await beginFix({ orgId: org.id, findingId: parsed.data.findingId, userId });
    made = begun.result;
    const { run } = begun;
    if (run && begun.method === "agent") after(run); // run() never throws: it records its own failure
    else if (run) made = await run();
  } catch (error) {
    // These three carry a sentence written for a person. Anything else gets the general one.
    if (error instanceof FixNotAvailableError || error instanceof FixForbiddenError || error instanceof FixAlreadyActiveError) {
      return { ok: false, message: error.message };
    }
    console.warn(`[fix] could not make a fix: ${error instanceof Error ? error.name : "unknown"}`);
    return FAILED;
  }

  revalidatePath(`/o/${org.slug}/apps/${made.appId}/audit`);
  redirect(`/o/${org.slug}/apps/${made.appId}/fixes/${made.fixId}`); // outside the try: redirect works by throwing
}
