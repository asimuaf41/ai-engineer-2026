import { Badge } from "@repo/ui/components/badge";
import type { Metadata } from "next";
import { CancelInviteButton } from "@/components/team/cancel-invite-button";
import { InviteForm } from "@/components/team/invite-form";
import { RemoveMemberButton } from "@/components/team/remove-member-button";
import { ADMIN_ROLES, requireOrg } from "@/lib/orgs";
import { createAdminClient } from "@/lib/supabase/admin";
import { createClient } from "@/lib/supabase/server";
import { cancelInvite, createInvite, removeMember } from "./actions";

export const metadata: Metadata = { title: "Team" };

// A fixed time zone, so the date reads the same wherever the page is rendered.
const DATE = new Intl.DateTimeFormat("en-GB", { day: "numeric", month: "short", year: "numeric", timeZone: "UTC" });
const ROLE_LABEL: Record<string, string> = { owner: "Owner", admin: "Admin", member: "Member" };

export default async function Page({ params }: { params: Promise<{ slug: string }> }) {
  const { slug } = await params;
  const { org, role, userId } = await requireOrg(slug);
  const canInvite = (ADMIN_ROLES as readonly string[]).includes(role);

  // Emails live in auth.users, so a server function lists them, and only for someone in this workspace.
  const members = await createAdminClient().schema("server").rpc("list_members", { p_org_id: org.id, p_actor: userId });
  if (members.error) throw new Error(`Could not load the team (database code ${members.error.code ?? "unknown"}).`);

  // As me: the database rules show invites to owners and admins only. token_hash is not readable.
  const invites = canInvite
    ? await (await createClient()).from("org_invites").select("id, email, role, expires_at").eq("org_id", org.id).is("accepted_at", null).order("created_at", { ascending: false })
    : null;
  if (invites?.error) throw new Error(`Could not load the invites (database code ${invites.error.code ?? "unknown"}).`);
  const now = new Date().toISOString();

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-8">
      <h1 className="text-h1 font-semibold">Team</h1>

      {canInvite ? (
        <section aria-labelledby="invite-title" className="flex flex-col gap-3 rounded-2xl border bg-card p-4 sm:p-6">
          <h2 id="invite-title" className="text-lg font-semibold">
            Invite a teammate
          </h2>
          <InviteForm create={createInvite.bind(null, org.slug)} />
        </section>
      ) : null}

      <section aria-labelledby="members-title" className="flex flex-col gap-3">
        <h2 id="members-title" className="text-lg font-semibold">
          Members
        </h2>
        <ul className="flex flex-col divide-y rounded-xl border bg-card">
          {members.data.map((member) => (
            <li key={member.user_id} className="flex flex-wrap items-center gap-3 p-4">
              <div className="min-w-0 flex-1">
                <p className="truncate font-medium">
                  {member.email}
                  {member.user_id === userId ? <span className="text-muted-foreground"> (you)</span> : null}
                </p>
                <p className="text-sm text-muted-foreground">Joined {DATE.format(new Date(member.joined_at))}</p>
              </div>
              <Badge variant="secondary">{ROLE_LABEL[member.role] ?? member.role}</Badge>
              {role === "owner" && member.role !== "owner" && member.user_id !== userId ? (
                <RemoveMemberButton userId={member.user_id} email={member.email} remove={removeMember.bind(null, org.slug)} />
              ) : null}
            </li>
          ))}
        </ul>
      </section>

      {invites ? (
        <section aria-labelledby="open-title" className="flex flex-col gap-3">
          <h2 id="open-title" className="text-lg font-semibold">
            Open invites
          </h2>
          {invites.data.length === 0 ? (
            <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">No open invites.</p>
          ) : (
            <ul className="flex flex-col divide-y rounded-xl border bg-card">
              {invites.data.map((invite) => {
                const expired = Date.parse(invite.expires_at) <= Date.parse(now);
                return (
                  <li key={invite.id} className="flex flex-wrap items-center gap-3 p-4">
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium">{invite.email}</p>
                      <p className="text-sm text-muted-foreground">{expired ? "Expired. Invite again to send a new link." : `Expires ${DATE.format(new Date(invite.expires_at))}`}</p>
                    </div>
                    <Badge variant="secondary">{ROLE_LABEL[invite.role] ?? invite.role}</Badge>
                    <CancelInviteButton inviteId={invite.id} email={invite.email} cancel={cancelInvite.bind(null, org.slug)} />
                  </li>
                );
              })}
            </ul>
          )}
        </section>
      ) : null}
    </div>
  );
}
