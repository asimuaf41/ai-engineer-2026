// Looks at, or accepts, an invite for the signed-in person. The database function does every check (hash, email,
// expiry, single use) in one transaction.
import "server-only";
import { hashInviteToken, isInviteToken } from "./token";
import { createAdminClient } from "@/lib/supabase/admin";

export type InviteOutcome = "ok" | "accepted" | "already_member" | "not_found" | "wrong_email" | "used" | "expired";
export type InviteResult = { outcome: InviteOutcome; name: string | null; slug: string | null };

export async function lookUpInvite(token: string, userId: string, accept: boolean): Promise<InviteResult> {
  if (!isInviteToken(token)) return { outcome: "not_found", name: null, slug: null };
  const { data, error } = await createAdminClient()
    .schema("server")
    .rpc("use_invite", { p_token_hash: hashInviteToken(token), p_user_id: userId, p_accept: accept });
  const row = data?.[0];
  if (error || !row) {
    console.warn(`[invite] could not read an invite: code=${error?.code ?? "none"}`);
    throw new Error("Could not check this invite.");
  }
  return { outcome: row.outcome as InviteOutcome, name: row.workspace_name, slug: row.workspace_slug };
}
