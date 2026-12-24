"use client";

import { Button } from "@repo/ui/components/button";
import { useRef, useState } from "react";
import { type CheckoutAction } from "@/components/billing/offer-cards";
import { PaywallSheet } from "@/components/billing/paywall-sheet";

// Design preview only: a button that opens the paywall, so the sheet can be scanned and tested open or closed, with a fake checkout.
export function PaywallPreview({ appId, startOpen, checkout }: { appId: string; startOpen: boolean; checkout: CheckoutAction }) {
  const [open, setOpen] = useState(startOpen);
  const button = useRef<HTMLButtonElement>(null);
  return (
    <>
      <Button ref={button} type="button" variant="outline" onClick={() => setOpen(true)}>
        Show the paywall
      </Button>
      <PaywallSheet open={open} onOpenChange={setOpen} appId={appId} returnFocusTo={button} checkout={checkout} />
    </>
  );
}
