"use client";

import { Button } from "@repo/ui/components/button";
import { LoaderCircleIcon } from "lucide-react";
import { useId, useState, useTransition } from "react";
import { PORTAL_MESSAGE, NETWORK_MESSAGE } from "@/lib/billing/messages";
import type { PortalResult } from "@/lib/billing/portal";

// "Manage billing": opens Stripe's customer portal (cancel at period end, update the card, invoices). Owners and admins only; the server checks again.
export function ManageButton({ action, variant = "outline" }: { action: () => Promise<PortalResult>; variant?: "outline" | "default" }) {
  const noteId = useId();
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);

  return (
    <div className="flex flex-col items-start gap-1 sm:items-end">
      <Button
        type="button"
        variant={variant}
        disabled={pending}
        aria-busy={pending}
        aria-describedby={problem ? noteId : undefined}
        onClick={() => {
          setProblem(null);
          startTransition(async () => {
            try {
              const result = await action();
              if ("url" in result && result.url.startsWith("https://")) {
                window.location.assign(result.url);
                return;
              }
              setProblem("error" in result ? PORTAL_MESSAGE[result.error] : PORTAL_MESSAGE.unavailable);
            } catch {
              setProblem(NETWORK_MESSAGE);
            }
          });
        }}
      >
        {pending ? <LoaderCircleIcon aria-hidden className="animate-spin motion-reduce:animate-none" /> : null}
        {pending ? "Opening…" : "Manage billing"}
      </Button>
      {problem ? (
        <p id={noteId} role="alert" className="max-w-xs text-sm text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
