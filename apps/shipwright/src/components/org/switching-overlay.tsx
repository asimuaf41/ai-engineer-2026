"use client";

// Covers the page below the top bar while another workspace loads, so the click is answered at once.
import { Skeleton } from "@repo/ui/components/skeleton";
import { useEffect } from "react";
import { createPortal } from "react-dom";

// Portalled to <body>: the top bar's backdrop blur would otherwise trap a "fixed" element inside the bar.
export function SwitchingOverlay({ name }: { name: string }) {
  // The old page is covered, so it must not be reachable by keyboard or screen reader either.
  useEffect(() => {
    const main = document.getElementById("main");
    main?.setAttribute("inert", "");
    return () => main?.removeAttribute("inert");
  }, []);
  return createPortal(
    <div role="status" className="fixed inset-x-0 top-14 bottom-0 z-30 overflow-hidden bg-background">
      <div className="container-page py-8 sm:py-12">
        <div className="mx-auto flex w-full max-w-4xl flex-col gap-6">
          <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">Switching to {name}…</p>
          <Skeleton className="h-10 w-32" />
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
            <Skeleton className="h-32 rounded-xl" />
            <Skeleton className="h-32 rounded-xl" />
          </div>
        </div>
      </div>
    </div>,
    document.body,
  );
}
