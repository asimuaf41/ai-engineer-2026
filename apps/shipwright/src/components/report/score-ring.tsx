"use client";

// The production score as a ring and a big number. The number and the ring come from the REPORT (the database's score), never
// from a calculation here. It counts up only when this score is new to this person on this device; otherwise it shows the final
// value at once. "Reduce motion" always shows the final value at once.
// The server renders the final number. After the page loads (an effect, so server and browser never disagree during hydration)
// we look in localStorage; if this audit's score is unseen we rewind to the previous score and animate to the real one.
import { duration, ease } from "@repo/ui/lib/motion";
import { cn } from "@repo/ui/lib/utils";
import { animate, motion, useMotionValue, useReducedMotion, useTransform } from "motion/react";
import { useEffect } from "react";
import type { ScoreBand } from "@repo/ai/shared";
import { shouldCountUp } from "@/lib/report/home-core";

const SIZE = 132;
const STROKE = 10;
const RADIUS = (SIZE - STROKE) / 2;

// The ring colour follows the band. Whole class names, so Tailwind can see them.
const RING: Record<Exclude<ScoreBand, "unknown">, string> = { risky: "stroke-critical", needs_work: "stroke-high", ready: "stroke-success" };

type Props = { appId: string; score: number; previous: number | null; lastAuditId: string | null; band: Exclude<ScoreBand, "unknown">; alt: string; className?: string };

export function ScoreRing({ appId, score, previous, lastAuditId, band, alt, className }: Props) {
  const reduce = useReducedMotion() ?? false;
  const shown = useMotionValue(score);
  const rounded = useTransform(shown, (value) => Math.round(value));
  const fraction = useTransform(shown, (value) => value / 100);

  useEffect(() => {
    const key = `seen-score:${appId}`;
    let seen: string | null = null;
    try {
      seen = window.localStorage.getItem(key);
    } catch {
      // Storage can be blocked (private mode). Then we simply don't count up.
      return;
    }
    const count = shouldCountUp({ lastAuditId, seenAuditId: seen, now: score, previous, reducedMotion: reduce });
    const remember = () => {
      if (!lastAuditId) return;
      try {
        window.localStorage.setItem(key, lastAuditId);
      } catch {
        // Not saving is fine: the next visit just counts up again.
      }
    };
    let controls: ReturnType<typeof animate> | undefined;
    if (count && previous !== null) {
      shown.set(previous);
      controls = animate(shown, score, { duration: duration.slow * 2, ease: ease.out });
      // Remembered only when it finished: a page that closes half way (or React's double effect in development) counts up again next time.
      void controls.then(remember, () => undefined);
    } else {
      shown.set(score);
      remember();
    }
    return () => controls?.stop();
  }, [appId, lastAuditId, previous, reduce, score, shown]);

  return (
    <div role="img" aria-label={alt} className={cn("relative size-33 shrink-0", className)}>
      <svg aria-hidden viewBox={`0 0 ${SIZE} ${SIZE}`} className="size-full -rotate-90">
        <circle cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} fill="none" strokeWidth={STROKE} className="stroke-muted" />
        <motion.circle cx={SIZE / 2} cy={SIZE / 2} r={RADIUS} fill="none" strokeWidth={STROKE} strokeLinecap="round" className={RING[band]} style={{ pathLength: fraction }} />
      </svg>
      <p aria-hidden className="absolute inset-0 flex flex-col items-center justify-center leading-none">
        <motion.span className="text-4xl font-semibold tabular-nums">{rounded}</motion.span>
        <span className="mt-1 text-xs text-muted-foreground">out of 100</span>
      </p>
    </div>
  );
}
