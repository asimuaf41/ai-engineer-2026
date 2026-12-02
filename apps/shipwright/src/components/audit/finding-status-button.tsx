"use client";

import { Button } from "@repo/ui/components/button";
import { useState, useTransition } from "react";
import type { StatusAction, StatusTarget } from "@/lib/audit/view-model";

// Dismiss ("I know, leave it") and Reopen. The server checks who you are and what the finding is again; this only asks.
// While it works the button is disabled, and if the server says no, the reason shows right here.
export function FindingStatusButton({ slug, findingId, title, target, action }: { slug: string; findingId: string; title: string; target: StatusTarget; action: StatusAction }) {
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  const label = target === "dismissed" ? "Dismiss" : "Reopen";

  function press() {
    setProblem(null);
    startTransition(async () => {
      const result = await action(slug, findingId, target);
      if (!result.ok) setProblem(result.message);
      // The card moves to another list and this button goes away: put the keyboard focus somewhere stable instead of losing it.
      else document.getElementById("findings-title")?.focus();
    });
  }

  return (
    <div className="flex flex-col gap-1">
      <Button type="button" size="sm" variant="outline" onClick={press} disabled={pending} aria-busy={pending} aria-label={pending ? undefined : `${label} finding: ${title}`}>
        {pending ? `${label === "Dismiss" ? "Dismissing" : "Reopening"}…` : label}
      </Button>
      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
