"use client";

// Email + role, and after creating: the link once, to copy. It is never shown again (only its hash is stored).
import { Button } from "@repo/ui/components/button";
import { Input } from "@repo/ui/components/input";
import { Label } from "@repo/ui/components/label";
import { useActionState, useState } from "react";
import type { InviteState } from "@/app/(private)/o/[slug]/team/actions";

const DELIVERY = {
  sent: "We emailed the link. You can also copy it here.",
  printed: "Development: the link is printed in your terminal and nothing was emailed.",
  not_set_up: "Email isn't set up, so nothing was sent. Copy the link and send it yourself.",
  failed: "We couldn't send the email. Copy the link and send it yourself.",
} as const;

export function InviteForm({ create }: { create: (previous: InviteState, formData: FormData) => Promise<InviteState> }) {
  const [state, action, pending] = useActionState(create, { status: "idle" });
  const [copied, setCopied] = useState<string | null>(null);
  const failed = state.status === "error";

  const copy = async (link: string) => {
    try {
      await navigator.clipboard.writeText(link);
      setCopied(link);
    } catch {
      setCopied(null); // the box is selectable, so they can still copy by hand
    }
  };

  return (
    <div className="flex flex-col gap-4">
      <form action={action} noValidate className="flex flex-col gap-3 sm:flex-row sm:items-end">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          <Label htmlFor="invite-email">Email</Label>
          <Input
            id="invite-email"
            name="email"
            type="email"
            autoComplete="off"
            required
            maxLength={254}
            placeholder="teammate@company.com"
            defaultValue={failed ? state.email : ""}
            aria-invalid={failed}
            aria-describedby={failed ? "invite-error" : undefined}
            className="h-11"
          />
        </div>
        <div className="flex flex-col gap-2">
          <Label htmlFor="invite-role">Role</Label>
          <select id="invite-role" name="role" defaultValue="member" className="h-11 rounded-lg border bg-background px-3 text-sm outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
            <option value="member">Member</option>
            <option value="admin">Admin</option>
          </select>
        </div>
        <Button type="submit" size="lg" className="h-11" disabled={pending} aria-busy={pending}>
          {pending ? "Inviting…" : "Invite"}
        </Button>
      </form>

      {failed ? (
        <p id="invite-error" role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      ) : null}

      {state.status === "created" ? (
        <div role="status" className="flex flex-col gap-2 rounded-xl border bg-muted/40 p-3">
          <p className="text-sm font-medium [overflow-wrap:anywhere]">Invite created for {state.email}.</p>
          <p className="text-sm text-muted-foreground">
            {DELIVERY[state.delivery]} It works once, for 7 days, only for that email. You won&apos;t see it again.
          </p>
          <div className="flex flex-col gap-2 sm:flex-row">
            <Input readOnly aria-label="Invite link" value={state.link} onFocus={(event) => event.currentTarget.select()} className="h-11 font-mono text-xs" />
            <Button type="button" variant="outline" size="lg" className="h-11" onClick={() => copy(state.link)}>
              {copied === state.link ? "Copied" : "Copy link"}
            </Button>
          </div>
        </div>
      ) : null}
    </div>
  );
}
