"use client";

// "What Shipwright fixed": one row per fix, in words a founder can forward to an investor.
// With live proof the row shows what a stranger could do BEFORE and what they can do AFTER. Without it, the row says plainly
// "Fixed in code" (never a made-up before and after). No fixes at all: nothing is drawn, not even an empty box.
import { Badge } from "@repo/ui/components/badge";
import { Button } from "@repo/ui/components/button";
import { duration, ease, fadeUp } from "@repo/ui/lib/motion";
import { cn } from "@repo/ui/lib/utils";
import { CheckIcon, ExternalLinkIcon } from "lucide-react";
import { motion } from "motion/react";
import { useEffect, useId, useRef, useState } from "react";
import { confirmedOn, fixedProof, prLabel, safeHref, type FixedItem } from "@/lib/report/progress-core";

export function FixedList({ fixed }: { fixed: readonly FixedItem[] }) {
  if (fixed.length === 0) return null;
  return (
    <section aria-labelledby="fixed-title" className="flex flex-col gap-4">
      <h2 id="fixed-title" className="text-lg font-semibold">
        What Shipwright fixed
      </h2>
      <ul className="grid grid-cols-1 gap-3">
        {fixed.map((fix) => (
          <FixedRow key={fix.id} fix={fix} />
        ))}
      </ul>
    </section>
  );
}

function FixedRow({ fix }: { fix: FixedItem }) {
  const titleId = useId();
  const proof = fixedProof(fix);
  const date = confirmedOn(fix);
  const href = fix.pr ? safeHref(fix.pr.url) : null;

  return (
    // Fades up ONCE when it first scrolls into view. No stagger, and with "reduce motion" nothing moves.
    <motion.li
      // The server cannot know the "reduce motion" setting, so the row always starts hidden (server and browser agree, no hydration
      // mismatch) and CSS has the last word: with the setting on, the row is simply there, no fade and no movement.
      className="min-w-0 motion-reduce:opacity-100! motion-reduce:transform-none!"
      initial="hidden"
      whileInView="visible"
      viewport={{ once: true, margin: "0px 0px -10% 0px" }}
      variants={fadeUp}
      transition={{ duration: duration.slow, ease: ease.out }}
    >
      <article aria-labelledby={titleId} className="flex h-full flex-col gap-3 rounded-xl border border-l-4 border-l-success bg-card p-4">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1.5">
          {/* The tick and the title stay together: a long title wraps next to the tick, never below it. */}
          <div className="flex min-w-0 items-start gap-2">
            <CheckIcon aria-hidden className="mt-1 size-4 shrink-0 text-success" />
            <h3 id={titleId} className="min-w-0 font-medium [overflow-wrap:anywhere]">
              <span className="sr-only">Fixed: </span>
              {fix.title}
            </h3>
          </div>
          <Badge variant={fix.severity} className="capitalize">
            {fix.severity}
          </Badge>
          <span className="ml-auto text-sm font-medium tabular-nums text-success">+{fix.points} points</span>
        </div>

        {proof === "live" ? (
          <dl className="grid grid-cols-[3.5rem_minmax(0,1fr)] gap-x-2 gap-y-1.5 text-sm">
            <dt className="font-medium">Before</dt>
            <dd>
              <Clamped text={fix.before?.summary ?? ""} tone="text-critical" />
            </dd>
            <dt className="font-medium">After</dt>
            <dd>
              <Clamped text={fix.after?.summary ?? ""} tone="text-success" />
            </dd>
          </dl>
        ) : (
          <p className="text-sm text-muted-foreground">Fixed in code.{date ? ` Confirmed by the audit on ${date}.` : ""}</p>
        )}

        {fix.pr && href ? (
          <Button asChild variant="outline" size="sm" className="self-start">
            <a href={href} target="_blank" rel="noopener noreferrer">
              {prLabel(fix.pr.number)}
              <ExternalLinkIcon aria-hidden data-icon="inline-end" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </Button>
        ) : null}
      </article>
    </motion.li>
  );
}

// Text cut to 2 lines, with a "more" button only if it really is cut (measured in the browser: the width decides, not the character count).
function Clamped({ text, tone }: { text: string; tone: string }) {
  const id = useId();
  const ref = useRef<HTMLParagraphElement>(null);
  const [open, setOpen] = useState(false);
  const [cut, setCut] = useState(false);

  useEffect(() => {
    const element = ref.current;
    if (!element) return;
    const measure = () => {
      if (!open) setCut(element.scrollHeight > element.clientHeight + 1);
    };
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(element);
    return () => observer.disconnect();
  }, [open, text]);

  return (
    <>
      <p id={id} ref={ref} className={cn("[overflow-wrap:anywhere]", tone, !open && "line-clamp-2")}>
        {text}
      </p>
      {cut || open ? (
        <button
          type="button"
          aria-expanded={open}
          aria-controls={id}
          onClick={() => setOpen((value) => !value)}
          className="inline-flex min-h-11 items-center rounded-sm text-sm text-muted-foreground underline underline-offset-4 outline-none hover:text-foreground focus-visible:ring-3 focus-visible:ring-ring/50"
        >
          {open ? "less" : "more"}
        </button>
      ) : null}
    </>
  );
}
