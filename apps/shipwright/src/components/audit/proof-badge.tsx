"use client";

import { Badge } from "@repo/ui/components/badge";
import { duration, ease } from "@repo/ui/lib/motion";
import { CircleHelpIcon, FileCodeIcon, ShieldAlertIcon, ShieldCheckIcon } from "lucide-react";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { PROOF_LABEL, type ProofState } from "@/lib/audit/view-model";

// The words carry the meaning; the icon and color only help.
const LOOK = {
  proven: { variant: "default", Icon: ShieldAlertIcon },
  not_reproduced: { variant: "success", Icon: ShieldCheckIcon },
  couldnt_check: { variant: "secondary", Icon: CircleHelpIcon },
  code_only: { variant: "outline", Icon: FileCodeIcon },
} as const;

// How sure we are about a finding. When a re-check changes the answer, the new badge fades in (not on first load, and not at all
// with "reduce motion").
export function ProofBadge({ state }: { state: ProofState }) {
  const reduce = useReducedMotion();
  const { variant, Icon } = LOOK[state];
  return (
    <AnimatePresence mode="wait" initial={false}>
      <motion.span
        key={state}
        className="inline-flex"
        initial={reduce ? false : { opacity: 0, scale: 0.9 }}
        animate={{ opacity: 1, scale: 1 }}
        {...(reduce ? {} : { exit: { opacity: 0, scale: 0.9 } })}
        transition={{ duration: reduce ? 0 : duration.fast, ease: ease.out }}
      >
        <Badge variant={variant}>
          <Icon aria-hidden data-icon="inline-start" />
          {PROOF_LABEL[state]}
        </Badge>
      </motion.span>
    </AnimatePresence>
  );
}
