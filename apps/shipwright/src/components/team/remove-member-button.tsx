"use client";

import { Button } from "@repo/ui/components/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@repo/ui/components/dialog";
import { useActionState } from "react";
import type { ChangeState } from "@/app/(private)/o/[slug]/team/actions";

export function RemoveMemberButton({ userId, email, remove }: { userId: string; email: string; remove: (previous: ChangeState, formData: FormData) => Promise<ChangeState> }) {
  const [state, action, pending] = useActionState(remove, { status: "idle" });
  return (
    <Dialog>
      <DialogTrigger asChild>
        <Button type="button" variant="outline">
          Remove<span className="sr-only"> {email}</span>
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Remove this person?</DialogTitle>
          <DialogDescription className="[overflow-wrap:anywhere]">{email} loses access to this workspace and all its apps at once. You can invite them again later.</DialogDescription>
        </DialogHeader>
        {state.status === "error" ? (
          <p role="alert" className="text-sm text-destructive">
            {state.message}
          </p>
        ) : null}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              Keep
            </Button>
          </DialogClose>
          <form action={action}>
            <input type="hidden" name="userId" value={userId} />
            <Button type="submit" variant="destructive" disabled={pending} aria-busy={pending}>
              {pending ? "Removing…" : "Remove"}
            </Button>
          </form>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
