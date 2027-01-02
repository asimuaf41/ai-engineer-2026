"use client";

// "New workspace" from the top bar: one field, in a dialog. It uses the same server action as onboarding.
import { Button } from "@repo/ui/components/button";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@repo/ui/components/dialog";
import { Input } from "@repo/ui/components/input";
import { Label } from "@repo/ui/components/label";
import { LoaderCircleIcon, TriangleAlertIcon } from "lucide-react";
import { type RefObject, useActionState, useEffect, useRef } from "react";
import { useFormStatus } from "react-dom";
import { createOrg, type CreateOrgState } from "@/lib/orgs/create-org";

const IDLE: CreateOrgState = { status: "idle" };

function SubmitButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="lg" className="h-11 w-full" disabled={pending} aria-busy={pending}>
      {pending ? (
        <>
          <LoaderCircleIcon aria-hidden className="animate-spin motion-reduce:animate-none" />
          Creating your workspace…
        </>
      ) : (
        "Create workspace"
      )}
    </Button>
  );
}

// Its own component inside the dialog: closing the dialog unmounts it, so an old error never shows the next time.
function NewWorkspaceForm({ pendingRef }: { pendingRef: RefObject<boolean> }) {
  const [state, action, pending] = useActionState(createOrg, IDLE);
  const failed = state.status === "error";

  useEffect(() => {
    pendingRef.current = pending;
    return () => {
      pendingRef.current = false;
    };
  }, [pending, pendingRef]);

  return (
    <form action={action} className="flex flex-col gap-4" noValidate>
      <input type="hidden" name="intent" value="additional" />
      <div className="flex flex-col gap-2">
        <Label htmlFor="new-workspace-name">Workspace name</Label>
        <Input
          id="new-workspace-name"
          name="name"
          autoComplete="off"
          maxLength={80}
          required
          defaultValue={failed ? state.name : ""}
          aria-invalid={failed}
          aria-describedby={failed ? "new-workspace-name-error" : undefined}
          className="h-11 text-base"
        />
        {failed ? (
          <p id="new-workspace-name-error" role="alert" className="flex items-start gap-2 text-sm text-destructive">
            <TriangleAlertIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
            {state.message}
          </p>
        ) : null}
      </div>
      <SubmitButton />
    </form>
  );
}

type Props = { open: boolean; onOpenChange: (open: boolean) => void; returnFocusRef: RefObject<HTMLButtonElement | null> };

export function NewWorkspaceDialog({ open, onOpenChange, returnFocusRef }: Props) {
  const pendingRef = useRef(false);
  return (
    // While a workspace is being created the dialog stays open: reopening it would offer a second, duplicate submit.
    <Dialog open={open} onOpenChange={(next) => (next || !pendingRef.current) && onOpenChange(next)}>
      <DialogContent
        // It is opened from a menu item, not a DialogTrigger, so say where the keyboard focus goes back to.
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          returnFocusRef.current?.focus();
        }}
      >
        <DialogHeader>
          <DialogTitle>New workspace</DialogTitle>
          <DialogDescription>A separate space with its own apps and team. You will be its owner.</DialogDescription>
        </DialogHeader>
        <NewWorkspaceForm pendingRef={pendingRef} />
      </DialogContent>
    </Dialog>
  );
}
