"use client";

import { Button } from "@repo/ui/components/button";
import { unstable_rethrow } from "next/navigation";
import { useState, useTransition } from "react";
import type { FixTarget, RefreshAction } from "@/lib/fix/view-model";

// Asks GitHub whether the pull request was merged or closed.
export function RefreshButton({ target, action }: { target: FixTarget; action: RefreshAction }) {
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);

  function press() {
    setProblem(null);
    startTransition(async () => {
      try {
        const result = await action(target);
        if (!result.ok) setProblem(result.message);
      } catch (error) {
        unstable_rethrow(error);
        setProblem("We couldn't reach the server. Check your connection and try again.");
      }
    });
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button type="button" size="sm" variant="outline" onClick={press} disabled={pending} aria-busy={pending}>
        {pending ? "Checking…" : "Refresh"}
      </Button>
      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
