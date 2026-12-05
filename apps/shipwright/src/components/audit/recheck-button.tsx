"use client";

import { Button } from "@repo/ui/components/button";
import { useState, useTransition } from "react";
import type { RecheckAction, RecheckResult } from "@/lib/audit/view-model";

// "Re-check": runs the live check of this one finding again. The server checks who you are and how often you ask; this only asks.
// The answer stays under the button, so a check that changes nothing still says what it saw.
export function RecheckButton({ slug, findingId, title, action }: { slug: string; findingId: string; title: string; action: RecheckAction }) {
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<RecheckResult | null>(null);

  function press() {
    setResult(null);
    startTransition(async () => {
      try {
        setResult(await action(slug, findingId));
      } catch {
        // The request itself did not get through (offline, a new deployment).
        setResult({ ok: false, message: "We couldn't check this just now. Please try again." });
      }
    });
  }

  return (
    <div className="flex min-w-0 flex-col gap-1">
      <Button type="button" size="sm" variant="outline" onClick={press} disabled={pending} aria-busy={pending} aria-label={pending ? undefined : `Re-check finding: ${title}`}>
        {pending ? "Checking…" : "Re-check"}
      </Button>
      <p role="status" className="text-sm text-muted-foreground [overflow-wrap:anywhere] empty:hidden">
        {result?.ok ? result.message : ""}
      </p>
      {result && !result.ok ? (
        <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">
          {result.message}
        </p>
      ) : null}
    </div>
  );
}
