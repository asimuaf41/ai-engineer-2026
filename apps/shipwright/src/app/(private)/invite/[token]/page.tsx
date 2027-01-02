import { Button } from "@repo/ui/components/button";
import type { Metadata } from "next";
import Link from "next/link";
import { PrivateHeader } from "@/components/org/private-header";
import { AcceptButton } from "@/components/team/accept-button";
import { requireUser } from "@/lib/auth";
import { signOut } from "@/lib/auth-actions";
import { isInviteToken } from "@/lib/invites/token";
import { lookUpInvite, type InviteOutcome } from "@/lib/invites/use";
import { listMyOrgs } from "@/lib/orgs";
import { acceptInvite } from "./actions";

// The address holds a secret: not for search engines, and never sent on to another site.
export const metadata: Metadata = { title: "Join a workspace", robots: { index: false, follow: false }, referrer: "no-referrer" };

const PROBLEM: Record<Exclude<InviteOutcome, "ok" | "accepted">, string> = {
  already_member: "You're already in this workspace.",
  used: "This invite was already used.",
  expired: "This invite has expired. Ask for a new one.",
  wrong_email: "This invite is for a different email.",
  not_found: "This invite link doesn't work.",
};

export default async function Page({ params }: { params: Promise<{ token: string }> }) {
  const { token } = await params;
  // Signed out: sign in first, then back here. A broken address is not remembered.
  const user = await requireUser(isInviteToken(token) ? `/invite/${token}` : "/onboarding");
  const invite = await lookUpInvite(token, user.id, false);
  // An expired or old link does not make someone a member: only link to a workspace they can open.
  const home = (await listMyOrgs()).some((org) => org.slug === invite.slug) ? `/o/${invite.slug}` : "/onboarding";

  return (
    <>
      <PrivateHeader />
      <main id="main" tabIndex={-1} className="focus:outline-none">
        <div className="container-page flex justify-center py-16 sm:py-24">
          <section aria-labelledby="invite-title" className="flex w-full max-w-md flex-col gap-4 rounded-2xl border bg-card p-6 text-center">
            {invite.outcome === "ok" || invite.outcome === "accepted" ? (
              <>
                <h1 id="invite-title" className="text-h2 font-semibold [overflow-wrap:anywhere]">
                  Join {invite.name}
                </h1>
                <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">You are signed in as {user.email}.</p>
                <form action={acceptInvite.bind(null, token)}>
                  <AcceptButton />
                </form>
              </>
            ) : (
              <>
                <h1 id="invite-title" role="alert" className="text-lg font-semibold">
                  {PROBLEM[invite.outcome]}
                </h1>
                {invite.outcome === "wrong_email" ? (
                  <>
                    <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
                      You are signed in as {user.email}. Sign out, then open the invite link again with the invited email.
                    </p>
                    <form action={signOut}>
                      <Button type="submit" variant="outline" size="lg" className="h-11 w-full">
                        Sign out
                      </Button>
                    </form>
                  </>
                ) : (
                  <Button asChild size="lg" className="h-11">
                    <Link href={home}>Go to your workspace</Link>
                  </Button>
                )}
              </>
            )}
          </section>
        </div>
      </main>
    </>
  );
}
