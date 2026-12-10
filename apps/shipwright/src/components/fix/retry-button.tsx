"use client";

import { Button } from "@repo/ui/components/button";
import { unstable_rethrow } from "next/navigation";
import { useState, useTransition } from "react";
import type { FixAction } from "@/lib/audit/view-model";

// "Try again" / "Make a new fix": the same server action as the button on the audit card. Success redirects to the new fix.
export function RetryButton({ label, slug, findingId, action }: { label: string; slug: string; findingId: string; action: FixAction }) {
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);

  function press() {
    setProblem(null);
    startTransition(async () => {
      try {
        const result = await action(slug, findingId);
        if (result) setProblem(result.message);
      } catch (error) {
        unstable_rethrow(error); // the redirect after success must still happen
        setProblem("We couldn't reach the server. Check your connection and try again.");
      }
    });
  }

  return (
    <div className="flex flex-col items-start gap-1">
      <Button type="button" size="sm" onClick={press} disabled={pending} aria-busy={pending}>
        {pending ? "Making your fix…" : label}
      </Button>
      {problem ? (
        <p role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
