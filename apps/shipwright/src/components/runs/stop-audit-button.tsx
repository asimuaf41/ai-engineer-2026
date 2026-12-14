"use client";

// "Stop" with a confirmation. Any member can use it. The server action tells us what happened, and a second click (or a second tab)
// gets "Already stopped" instead of an error.
import { Button } from "@repo/ui/components/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@repo/ui/components/dialog";
import { useState, useTransition } from "react";
import type { StopAction, StopResult } from "@/lib/audit/view-model";

const MESSAGE: Record<StopResult, string> = {
  stopped: "Stopping…",
  already: "Already stopped.",
  forbidden: "You can’t do this.",
  error: "We couldn’t stop it. Please try again.",
};

// `onDone` runs when the audit is over (stopped now, or already): the card reads the database again and the page shows the result.
export function StopAuditButton({ slug, scanId, stop, onDone }: { slug: string; scanId: string; stop: StopAction; onDone?: () => void }) {
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<StopResult | null>(null);
  const [pending, startTransition] = useTransition();

  function confirm() {
    startTransition(async () => {
      const outcome = await stop(slug, scanId);
      setResult(outcome);
      setOpen(false);
      // "stopped" and "already" both mean the scan is over.
      if (outcome === "stopped" || outcome === "already") onDone?.();
    });
  }

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogTrigger asChild>
          <Button type="button" variant="outline" className="h-11" disabled={pending || result === "stopped" || result === "already"}>
            Stop audit
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>Stop this audit?</DialogTitle>
            <DialogDescription>Findings so far are kept.</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" className="h-11" onClick={() => setOpen(false)} disabled={pending}>
              Keep going
            </Button>
            <Button type="button" variant="destructive" className="h-11" onClick={confirm} disabled={pending}>
              {pending ? "Stopping…" : "Stop audit"}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {result ? (
        <p role={result === "error" || result === "forbidden" ? "alert" : "status"} className="text-sm text-muted-foreground">
          {MESSAGE[result]}
        </p>
      ) : null}
    </div>
  );
}
