"use client";

import { Button } from "@repo/ui/components/button";
import { LoaderCircleIcon } from "lucide-react";
import { usePathname, useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import type { ConfirmResult } from "@/lib/billing/confirm";
import { nextPollDelayMs, pollPhase, type PollPhase } from "@/lib/billing/poll";

export type ConfirmAction = (slug: string, appId: string, sessionId: string) => Promise<ConfirmResult>;

// "Confirming your payment…". Stripe sent the person back, but the plan may not be written yet. Ask the server every 2 seconds, at most
// 15 times (30 s). Paid: drop ?checkout= from the address and re-read the page. Still not paid after 30 s: say so honestly.
// `startPhase` lets the design preview show each state without waiting 30 seconds.
export function PaymentStatus({ slug, appId, sessionId, confirm, startPhase = "confirming" }: { slug: string; appId: string; sessionId: string; confirm: ConfirmAction; startPhase?: PollPhase }) {
  const router = useRouter();
  const pathname = usePathname();
  const [phase, setPhase] = useState<PollPhase | "not_yours">(startPhase);

  const [round, setRound] = useState(0);

  useEffect(() => {
    // The preview freezes one phase on purpose.
    if (startPhase === "still_confirming") return;
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;

    async function ask(tries: number) {
      let state: ConfirmResult["state"] = "error";
      try {
        state = (await confirm(slug, appId, sessionId)).state;
      } catch {
        state = "error"; // a network blip: keep asking until the 30 s are up
      }
      if (cancelled) return;
      if (state === "not_yours") {
        setPhase("not_yours");
        return;
      }
      if (state === "confirmed") {
        // Take ?checkout= out of the address (a refresh must not poll again), then draw the real state.
        router.replace(pathname, { scroll: false });
        router.refresh();
        return;
      }
      const next = tries + 1;
      const wait = nextPollDelayMs(next);
      if (wait === null) {
        setPhase(pollPhase(next));
        return;
      }
      timer = setTimeout(() => void ask(next), wait);
    }

    void ask(0);
    return () => {
      cancelled = true;
      if (timer) clearTimeout(timer);
    };
  }, [slug, appId, sessionId, confirm, router, pathname, startPhase, round]);

  if (phase === "not_yours") {
    return (
      <div role="alert" className="rounded-xl border border-destructive/40 bg-destructive/5 p-4">
        <p className="font-medium">We couldn&apos;t match this payment to this app</p>
        <p className="text-sm text-muted-foreground">The link may be old or from another app. If you were charged, contact us and we will sort it out.</p>
      </div>
    );
  }
  if (phase === "still_confirming") {
    return (
      <div role="status" className="flex flex-col gap-3 rounded-xl border bg-muted/40 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <p className="font-medium">We haven&apos;t seen your payment yet</p>
          <p className="text-sm text-muted-foreground">If you were charged, it can take a minute to show up. Check again and we will ask once more.</p>
        </div>
        <Button
          type="button"
          variant="outline"
          onClick={() => {
            setPhase("confirming");
            setRound((n) => n + 1);
          }}
        >
          Check again
        </Button>
      </div>
    );
  }
  return (
    <div role="status" aria-live="polite" className="flex items-center gap-3 rounded-xl border bg-muted/40 p-4">
      <LoaderCircleIcon aria-hidden className="size-5 animate-spin motion-reduce:animate-none" />
      <div>
        <p className="font-medium">Confirming your payment…</p>
        <p className="text-sm text-muted-foreground">This usually takes a few seconds.</p>
      </div>
    </div>
  );
}
