"use client";

import { Button } from "@repo/ui/components/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@repo/ui/components/dialog";
import { unstable_rethrow } from "next/navigation";
import { useState, useTransition } from "react";
import type { DiscardAction } from "@/lib/fix/view-model";

// Discarding cannot be undone, so it asks first. The server checks the role and the status again.
export function DiscardButton({ slug, appId, fixId, action }: { slug: string; appId: string; fixId: string; action: DiscardAction }) {
  const [open, setOpen] = useState(false);
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);

  function press() {
    setProblem(null);
    startTransition(async () => {
      try {
        const result = await action(slug, appId, fixId);
        if (result.ok) setOpen(false);
        else setProblem(result.message);
      } catch (error) {
        unstable_rethrow(error);
        setProblem("We couldn't reach the server. Check your connection and try again.");
      }
    });
  }

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button type="button" variant="outline" size="sm">
          Discard
        </Button>
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Discard this fix?</DialogTitle>
          <DialogDescription>Nothing on GitHub changes. This fix can’t be brought back, but you can make a new one from the audit.</DialogDescription>
        </DialogHeader>
        {problem ? (
          <p role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        ) : null}
        <DialogFooter>
          <DialogClose asChild>
            <Button type="button" variant="outline">
              Keep it
            </Button>
          </DialogClose>
          <Button type="button" variant="destructive" onClick={press} disabled={pending} aria-busy={pending}>
            {pending ? "Discarding…" : "Discard fix"}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
