"use client";

import { Button } from "@repo/ui/components/button";
import { useActionState } from "react";
import type { ChangeState } from "@/app/(private)/o/[slug]/team/actions";

export function CancelInviteButton({ inviteId, email, cancel }: { inviteId: string; email: string; cancel: (previous: ChangeState, formData: FormData) => Promise<ChangeState> }) {
  const [state, action, pending] = useActionState(cancel, { status: "idle" });
  return (
    <form action={action} className="flex flex-col items-end gap-1">
      <input type="hidden" name="inviteId" value={inviteId} />
      <Button type="submit" variant="outline" disabled={pending} aria-busy={pending}>
        {pending ? "Cancelling…" : "Cancel"}
        <span className="sr-only"> invite for {email}</span>
      </Button>
      {state.status === "error" ? (
        <p role="alert" className="text-sm text-destructive">
          {state.message}
        </p>
      ) : null}
    </form>
  );
}
