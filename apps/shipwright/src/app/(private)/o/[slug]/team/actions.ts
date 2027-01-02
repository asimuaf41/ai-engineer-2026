"use server";

// Team changes. Server Actions are public endpoints, so each one checks the role (requireOrg) and the input again.
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { recordAudit } from "@/lib/audit";
import { sendInviteEmail, type Delivery } from "@/lib/invites/email";
import { hashInviteToken, makeInviteToken } from "@/lib/invites/token";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { allowInvite } from "@/lib/search-rate-limit";
import { SITE } from "@/lib/site";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";

export type InviteState =
  | { status: "idle" }
  | { status: "error"; message: string; email: string }
  | { status: "created"; email: string; link: string; delivery: Delivery };
export type ChangeState = { status: "idle" } | { status: "error"; message: string };

const InviteInput = z.object({
  email: z.string().trim().toLowerCase().pipe(z.email("That email address doesn't look right.").max(254)),
  role: z.enum(["admin", "member"]),
});
const Id = z.guid();
const FAILED = "That didn't work. Please try again in a moment.";

export async function createInvite(slug: string, _previous: InviteState, formData: FormData): Promise<InviteState> {
  const { org, userId } = await requireOrg(slug, ADMIN_ROLES);
  const typed = String(formData.get("email") ?? "");
  const fail = (message: string): InviteState => ({ status: "error", message, email: typed });

  const parsed = InviteInput.safeParse({ email: typed, role: formData.get("role") });
  if (!parsed.success) return fail(parsed.error.issues[0]?.message ?? FAILED);
  const { email, role } = parsed.data;
  if (!(await allowInvite(org.id, userId)).ok) return fail("That's a lot of invites. Please try again in an hour.");

  // An older open invite for this email is replaced. It also tells us if they are already here.
  const replaced = await createAdminClient().schema("server").rpc("replace_invite", { p_org_id: org.id, p_email: email, p_actor: userId });
  if (replaced.error) {
    console.warn(`[team] could not prepare an invite: code=${replaced.error.code}`);
    return fail(FAILED);
  }
  if (replaced.data === "member") return fail("That person is already in this workspace.");
  if (replaced.data !== "ok") return fail(FAILED);

  const token = makeInviteToken();
  const hash = hashInviteToken(token);
  // As the signed-in person: the database rules allow this only for owners and admins.
  const { error } = await (await createClient()).from("org_invites").insert({ org_id: org.id, email, role, token_hash: hash, created_by: userId });
  if (error) {
    console.warn(`[team] could not create an invite: code=${error.code}`);
    return fail(error.code === "23505" ? "An invite for that email was just created." : FAILED);
  }
  await recordAudit({ orgId: org.id, actorId: userId, action: "org.invite_created", metadata: { role } });

  const link = `${SITE.url}/invite/${token}`;
  const delivery = await sendInviteEmail({ to: email, orgName: org.name, link, key: `invite-${hash.slice(0, 40)}` });
  revalidatePath(`/o/${org.slug}/team`);
  return { status: "created", email, link, delivery };
}

export async function cancelInvite(slug: string, _previous: ChangeState, formData: FormData): Promise<ChangeState> {
  const { org, userId } = await requireOrg(slug, ADMIN_ROLES);
  const id = Id.safeParse(formData.get("inviteId"));
  if (!id.success) return { status: "error", message: FAILED };

  const { data, error } = await createAdminClient().schema("server").rpc("cancel_invite", { p_org_id: org.id, p_invite_id: id.data, p_actor: userId });
  if (error) console.warn(`[team] could not cancel an invite: code=${error.code}`);
  revalidatePath(`/o/${org.slug}/team`);
  return error || !data ? { status: "error", message: "We couldn't cancel that invite. It may already be used." } : { status: "idle" };
}

export async function removeMember(slug: string, _previous: ChangeState, formData: FormData): Promise<ChangeState> {
  const { org, userId } = await requireOrg(slug, ["owner"]);
  const id = Id.safeParse(formData.get("userId"));
  if (!id.success) return { status: "error", message: FAILED };

  const { data, error } = await createAdminClient().schema("server").rpc("remove_member", { p_org_id: org.id, p_user_id: id.data, p_actor: userId });
  if (error) console.warn(`[team] could not remove a member: code=${error.code}`);
  revalidatePath(`/o/${org.slug}/team`);
  return error || data !== "removed" ? { status: "error", message: "We couldn't remove that person." } : { status: "idle" };
}
