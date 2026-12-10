"use client";

import { Badge } from "@repo/ui/components/badge";
import { duration, ease } from "@repo/ui/lib/motion";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { FIX_STATUS_LABEL } from "@/lib/audit/view-model";
import type { FixStatus } from "@/lib/fix/types";

const VARIANT: Record<FixStatus, "default" | "secondary" | "outline" | "success" | "critical" | "medium"> = {
  generating: "secondary",
  awaiting_approval: "default",
  approved: "success",
  opened: "default",
  merged: "success",
  closed: "outline",
  failed: "critical",
  stale: "medium",
  discarded: "outline",
};

// The words carry the meaning; the color only helps. A new status fades in (not on first load, and not with "reduce motion").
export function StatusPill({ status }: { status: FixStatus }) {
  const reduce = useReducedMotion();
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.span
        key={status}
        className="inline-flex"
        initial={reduce ? false : { opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        {...(reduce ? {} : { exit: { opacity: 0, scale: 0.9 } })}
        transition={{ duration: reduce ? 0 : duration.fast, ease: ease.out }}
      >
        <Badge variant={VARIANT[status]}>{FIX_STATUS_LABEL[status]}</Badge>
      </motion.span>
    </AnimatePresence>
  );
}
