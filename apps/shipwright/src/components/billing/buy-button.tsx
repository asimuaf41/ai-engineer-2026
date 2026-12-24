"use client";

import { Button } from "@repo/ui/components/button";
import { LoaderCircleIcon } from "lucide-react";
import { useId, useState, useTransition, type ComponentProps } from "react";
import type { CheckoutResult } from "@/lib/billing/checkout-core";
import { CHECKOUT_MESSAGE, NETWORK_MESSAGE } from "@/lib/billing/messages";

// One "buy" button. `action` asks the server for a Stripe checkout address; the browser then goes there. The server decides the
// amount: this button only says WHAT (and for which app), never how much. On any problem the person is told nothing was charged.
export function BuyButton({
  label,
  action,
  variant = "default",
  size = "default",
  className,
  ...rest
}: { label: string; action: () => Promise<CheckoutResult>; variant?: ComponentProps<typeof Button>["variant"]; size?: ComponentProps<typeof Button>["size"]; className?: string } & Pick<ComponentProps<typeof Button>, "aria-label">) {
  const noteId = useId();
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);

  function press() {
    setProblem(null);
    startTransition(async () => {
      try {
        const result = await action();
        if ("url" in result && result.url.startsWith("https://")) {
          window.location.assign(result.url); // stays "pending" while the browser leaves
          return;
        }
        setProblem("error" in result ? CHECKOUT_MESSAGE[result.error] : CHECKOUT_MESSAGE.payment_unavailable);
      } catch {
        setProblem(NETWORK_MESSAGE);
      }
    });
  }

  return (
    <div className="flex flex-col gap-1">
      <Button type="button" variant={variant} size={size} className={className} onClick={press} disabled={pending} aria-busy={pending} aria-describedby={problem ? noteId : undefined} {...rest}>
        {pending ? <LoaderCircleIcon aria-hidden className="animate-spin motion-reduce:animate-none" /> : null}
        {pending ? "Opening checkout…" : label}
      </Button>
      {problem ? (
        <p id={noteId} role="alert" className="text-sm text-destructive">
          {problem}
        </p>
      ) : null}
    </div>
  );
}
