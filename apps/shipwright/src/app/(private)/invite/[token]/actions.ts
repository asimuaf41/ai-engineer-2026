"use server";

import { redirect } from "next/navigation";
import { requireUser } from "@/lib/auth";
import { lookUpInvite } from "@/lib/invites/use";
import { isInviteToken } from "@/lib/invites/token";

export async function acceptInvite(token: string): Promise<void> {
  if (!isInviteToken(token)) redirect("/onboarding");
  const user = await requireUser(`/invite/${token}`);
  const result = await lookUpInvite(token, user.id, true);
  if ((result.outcome === "accepted" || result.outcome === "already_member") && result.slug) redirect(`/o/${result.slug}`);
  redirect(`/invite/${token}`); // the page says what is wrong
}
