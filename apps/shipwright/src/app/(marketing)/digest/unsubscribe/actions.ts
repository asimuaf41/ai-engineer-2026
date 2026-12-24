"use server";

// The "Stop weekly emails" button. No sign-in needed: the signed link IS the proof (only we can sign it, for one org and one person).
import { redirect } from "next/navigation";
import { env } from "@/env";
import { optOutOfDigest } from "@/lib/digest/send";
import { verifyUnsubscribe } from "@/lib/digest/unsubscribe-token";

export async function unsubscribeAction(formData: FormData): Promise<void> {
  const token = formData.get("t");
  const target = env.DIGEST_SECRET ? verifyUnsubscribe(token, env.DIGEST_SECRET) : null;
  if (!target || typeof token !== "string") redirect("/digest/unsubscribe?state=bad");

  let ok = false;
  try {
    ok = await optOutOfDigest(target.orgId, target.userId);
  } catch (error) {
    // Codes only (DigestDbError carries no ids or addresses).
    console.error(`[digest] unsubscribe failed: ${error instanceof Error ? error.message : "unknown"}`);
    redirect(`/digest/unsubscribe?state=error&t=${encodeURIComponent(token)}`);
  }
  redirect(ok ? "/digest/unsubscribe?state=done" : "/digest/unsubscribe?state=bad");
}
