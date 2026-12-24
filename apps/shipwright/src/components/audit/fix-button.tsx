"use client";

import { Button } from "@repo/ui/components/button";
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle, DialogTrigger } from "@repo/ui/components/dialog";
import { unstable_rethrow } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { PaywallSheet } from "@/components/billing/paywall-sheet";
import type { FixAction } from "@/lib/audit/view-model";
import type { NeedsPlanNeed } from "@/lib/billing/errors";
import { SECRET_STEPS, type FixPlan } from "@/lib/fix/plan";

// The fix button of one finding, by plan. The server checks who you are, that the finding is yours and still open, and what may be done;
// this only asks. "expert" has no button here: the card shows its "Ask an expert" button as the main one instead.
export function FixButton({ plan, slug, appId, findingId, title, action }: { plan: Exclude<FixPlan, "expert">; slug: string; appId: string; findingId: string; title: string; action: FixAction }) {
  const noteId = useId();
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  // An app without a plan: "Fix it" opens the paywall instead of an error. Focus goes back to this button when it closes.
  const [paywall, setPaywall] = useState<{ need: NeedsPlanNeed; open: boolean } | null>(null);
  const button = useRef<HTMLButtonElement>(null);

  if (plan === "manual") {
    return (
      <Dialog>
        <DialogTrigger asChild>
          <Button type="button" size="sm" aria-label={`Show me how to fix: ${title}`}>
            Show me how
          </Button>
        </DialogTrigger>
        <DialogContent>
          <DialogHeader>
            <DialogTitle>How to fix this yourself</DialogTitle>
            <DialogDescription>A pull request can’t solve this one: the keys are already in your git history.</DialogDescription>
          </DialogHeader>
          <ol className="flex list-decimal flex-col gap-2 pl-5 text-sm">
            {SECRET_STEPS.map((step) => (
              <li key={step}>{step}</li>
            ))}
          </ol>
          <DialogFooter>
            <DialogClose asChild>
              <Button type="button">Close</Button>
            </DialogClose>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    );
  }

  function press() {
    setProblem(null);
    startTransition(async () => {
      // Success redirects to the review page, so an answer only comes back when something stopped it.
      try {
        const result = await action(slug, findingId);
        if (result?.error === "needs_plan") setPaywall({ need: result.need, open: true });
        else if (result) setProblem(result.message);
      } catch (error) {
        unstable_rethrow(error); // the redirect after success must still happen
        setProblem("We couldn't reach the server. Check your connection and try again."); // keeps the rest of the audit on screen
      }
    });
  }

  const ai = plan === "agent";
  const label = ai ? "Suggest a fix (AI)" : "Make a fix (free)";
  return (
    <div className="flex flex-col gap-1">
      <Button ref={button} type="button" size="sm" onClick={press} disabled={pending} aria-busy={pending} aria-label={pending ? undefined : `${label} for: ${title}`} aria-describedby={ai ? noteId : undefined}>
        {pending ? (ai ? "Starting…" : "Making your fix…") : label}
      </Button>
      {ai ? (
        <p id={noteId} className="text-xs text-muted-foreground">
          You review it before anything changes.
        </p>
      ) : null}
      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
      {paywall ? <PaywallSheet open={paywall.open} onOpenChange={(open) => !open && setPaywall((p) => (p ? { ...p, open: false } : p))} appId={appId} need={paywall.need} returnFocusTo={button} /> : null}
    </div>
  );
}
