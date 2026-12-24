"use client";

import { Button } from "@repo/ui/components/button";
import { Dialog, DialogClose, DialogDescription, DialogPanel, DialogPortal, DialogTitle } from "@repo/ui/components/dialog";
import { duration, ease } from "@repo/ui/lib/motion";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import type { RefObject } from "react";
import { type CheckoutAction, FixPackOffer, GuardianOffer } from "@/components/billing/offer-cards";
import { startCheckout } from "@/lib/billing/checkout";
import { FIX_PACK_PAUSED_TEXT, type NeedsPlanNeed } from "@/lib/billing/errors";

// "Fixes need a plan". Opened when "Fix it" comes back with needs_plan. Two cards: the Fix Pack (just this app, 30 days) and Guardian
// (highlighted). The dialog is Radix underneath, so Escape closes it, Tab stays inside it, and focus goes back to the button that opened it.
// Motion + AnimatePresence draw it; with "reduce motion" it only fades (no sliding).
export function PaywallSheet({
  open,
  onOpenChange,
  appId,
  need = "fix_pack_or_guardian",
  returnFocusTo,
  checkout = startCheckout,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  appId: string;
  need?: NeedsPlanNeed;
  // The "Fix it" button. Focus goes back to it when the sheet closes, even if that button was disabled while the request ran.
  returnFocusTo: RefObject<HTMLElement | null>;
  // Tests and the design preview pass a fake; the real one is the checkout Server Action.
  checkout?: CheckoutAction;
}) {
  const reduce = useReducedMotion();
  const move = reduce ? {} : { y: 24 };
  const transition = { duration: duration.base, ease: ease.out };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <AnimatePresence>
        {open ? (
          <DialogPortal forceMount>
            <motion.div aria-hidden className="fixed inset-0 z-50 bg-black/40" initial={{ opacity: 0 }} animate={{ opacity: 1 }} exit={{ opacity: 0 }} transition={transition} />
            <div className="pointer-events-none fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
              <DialogPanel
                asChild
                forceMount
                onCloseAutoFocus={(event) => {
                  event.preventDefault();
                  returnFocusTo.current?.focus();
                }}
              >
                <motion.div
                  className="pointer-events-auto flex max-h-dvh w-full max-w-3xl flex-col gap-4 overflow-y-auto rounded-t-2xl bg-popover p-4 text-popover-foreground shadow-xl ring-1 ring-foreground/10 outline-none sm:rounded-2xl sm:p-6"
                  initial={{ opacity: 0, ...move }}
                  animate={{ opacity: 1, y: 0 }}
                  exit={{ opacity: 0, ...move }}
                  transition={transition}
                >
                  <div className="flex flex-col gap-1">
                    <DialogTitle className="text-lg font-semibold">{need === "guardian" ? "This needs Guardian" : need === "fix_pack_paused" ? "Your Fix Pack is paused" : "Fixes need a plan"}</DialogTitle>
                    <DialogDescription className="text-sm text-muted-foreground">
                      {need === "fix_pack_paused"
                        ? `${FIX_PACK_PAUSED_TEXT} Guardian works for this app in the meantime.`
                        : "Pick one for this app. Your free report stays as it is, and nothing is charged until you finish checkout."}
                    </DialogDescription>
                  </div>
                  <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                    {need === "fix_pack_or_guardian" ? <FixPackOffer appId={appId} checkout={checkout} /> : null}
                    <GuardianOffer appId={appId} checkout={checkout} emphasized />
                  </div>
                  <div className="flex justify-end">
                    <DialogClose asChild>
                      <Button type="button" variant="ghost">
                        Not now
                      </Button>
                    </DialogClose>
                  </div>
                </motion.div>
              </DialogPanel>
            </div>
          </DialogPortal>
        ) : null}
      </AnimatePresence>
    </Dialog>
  );
}
