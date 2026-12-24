"use client";

// One open problem. Not a button: only its ONE call-to-action is. Severity is a word as well as a colour, and so is the proof.
import { Badge } from "@repo/ui/components/badge";
import { Button } from "@repo/ui/components/button";
import { cn } from "@repo/ui/lib/utils";
import { ExternalLinkIcon, LoaderCircleIcon } from "lucide-react";
import Link from "next/link";
import { unstable_rethrow } from "next/navigation";
import { useId, useRef, useState, useTransition } from "react";
import { ProofBadge } from "@/components/audit/proof-badge";
import type { CheckoutAction } from "@/components/billing/offer-cards";
import { PaywallSheet } from "@/components/billing/paywall-sheet";
import { placeLabel, type FixAction } from "@/lib/audit/view-model";
import type { NeedsPlanNeed } from "@/lib/billing/errors";
import { AREA_CHIPS, ctaFor, proofState, type OpenItem } from "@/lib/report/home-core";

const AREA_WORD = Object.fromEntries(AREA_CHIPS.map((chip) => [chip.id, chip.label])) as Record<OpenItem["area"], string>;
// Whole class names, so Tailwind can see them.
const STRIPE: Record<OpenItem["severity"], string> = { critical: "border-l-critical", high: "border-l-high", medium: "border-l-medium", low: "border-l-low" };

// `checkout` is for tests and the design preview (a fake instead of the real Stripe checkout).
type Props = { item: OpenItem; slug: string; appId: string; canFix: boolean; makeFix?: FixAction; sample?: boolean; checkout?: CheckoutAction };

export function IssueCard({ item, slug, appId, canFix, makeFix, sample = false, checkout }: Props) {
  const titleId = useId();
  const noteId = useId();
  const tipId = useId();
  const cta = ctaFor(item, canFix);
  const [pending, startTransition] = useTransition();
  const [problem, setProblem] = useState<string | null>(null);
  // "Fix it" on an app without a plan opens the paywall (no red error). Focus goes back to the button when it closes.
  const [paywall, setPaywall] = useState<{ need: NeedsPlanNeed; open: boolean } | null>(null);
  const fixButton = useRef<HTMLButtonElement>(null);
  // Sample mode: Esc hides the "Sign in to fix" note until the pointer or focus leaves (a hover note must be dismissible, WCAG 1.4.13).
  const [tipDismissed, setTipDismissed] = useState(false);
  const place = placeLabel({ filePath: item.filePath, line: item.line });

  return (
    <article id={`finding-${item.id}`} aria-labelledby={titleId} className={cn("flex h-full scroll-mt-24 flex-col gap-3 rounded-xl border border-l-4 bg-card p-4", STRIPE[item.severity])}>
      <div className="flex flex-wrap items-center gap-1.5">
        <Badge variant={item.severity} className="capitalize">
          {item.severity}
        </Badge>
        <ProofBadge state={proofState(item.proof)} />
        {item.isNew ? <Badge variant="secondary">New</Badge> : null}
        <span className="ml-auto text-sm font-medium tabular-nums">
          <span aria-hidden>−{item.points}</span>
          <span className="sr-only">costs {item.points} points</span>
        </span>
      </div>
      <div className="flex min-w-0 flex-col gap-1">
        <h3 id={titleId} className="font-medium [overflow-wrap:anywhere]">
          {item.title}
        </h3>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{item.summary}</p>
        <p className="text-sm text-muted-foreground">
          <span className="sr-only">Area: </span>
          {AREA_WORD[item.area]}
        </p>
        {place ? <code className="font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{place}</code> : null}
      </div>
      <div className="mt-auto flex flex-col gap-2 pt-1">
        {/* The public sample report: the button is shown but cannot be used. It stays focusable (aria-disabled, not disabled) so a
            keyboard or screen reader user also hears WHY: "Sign in to fix". */}
        {sample ? (
          <span
            className="group relative self-start"
            onKeyDown={(event) => {
              if (event.key === "Escape") setTipDismissed(true);
            }}
            onMouseLeave={() => setTipDismissed(false)}
            onBlur={() => setTipDismissed(false)}
          >
            <Button type="button" size="sm" variant="outline" aria-disabled="true" aria-describedby={tipId} className="cursor-not-allowed opacity-70" onClick={(event) => event.preventDefault()}>
              {cta.label}
              <span className="sr-only">: {item.title}</span>
            </Button>
            <span
              id={tipId}
              role="tooltip"
              data-dismissed={tipDismissed ? "" : undefined}
              className="pointer-events-none absolute bottom-full left-0 z-10 mb-1 hidden rounded-md border bg-popover px-2 py-1 text-xs whitespace-nowrap text-popover-foreground shadow-md group-focus-within:block group-hover:block data-dismissed:hidden!"
            >
              Sign in to fix
            </span>
          </span>
        ) : null}
        {!sample && cta.kind === "pr" ? (
          <Button asChild variant="outline" size="sm" className="self-start">
            <a href={cta.href} target="_blank" rel="noopener noreferrer">
              {cta.label}
              <ExternalLinkIcon aria-hidden data-icon="inline-end" />
              <span className="sr-only">(opens in a new tab)</span>
            </a>
          </Button>
        ) : null}
        {!sample && cta.kind === "fix_page" ? (
          <Button asChild variant="outline" size="sm" className="self-start">
            <Link href={`/o/${slug}/apps/${appId}/fixes/${cta.fixId}`}>{cta.label}</Link>
          </Button>
        ) : null}
        {!sample && cta.kind === "fix" ? (
          <Button
            ref={fixButton}
            type="button"
            size="sm"
            className="self-start"
            disabled={pending}
            aria-busy={pending}
            aria-describedby={problem ? noteId : undefined}
            onClick={() =>
              startTransition(async () => {
                setProblem(null);
                try {
                  // The server checks who you are and what may be done, then sends you to the review page.
                  if (!makeFix) return;
                  const result = await makeFix(slug, item.id);
                  if (!result.ok) {
                    if (result.error === "needs_plan") setPaywall({ need: result.need, open: true });
                    else setProblem(result.message);
                  }
                } catch (error) {
                  unstable_rethrow(error); // a redirect is thrown on purpose: let it through
                  setProblem("We couldn't make this fix. Nothing was changed. Please try again.");
                }
              })
            }
          >
            {pending ? <LoaderCircleIcon aria-hidden className="animate-spin motion-reduce:animate-none" /> : null}
            {pending ? "Making the fix…" : cta.label}
            <span className="sr-only">: {item.title}</span>
          </Button>
        ) : null}
        {!sample && cta.kind === "details" ? (
          <Button asChild variant="outline" size="sm" className="self-start">
            <Link href={`/o/${slug}/apps/${appId}/audit`}>
              {cta.label}
              <span className="sr-only">: {item.title}</span>
            </Link>
          </Button>
        ) : null}
        {problem ? (
          <p id={noteId} role="alert" className="text-sm text-destructive">
            {problem}
          </p>
        ) : null}
      </div>
      {paywall ? <PaywallSheet open={paywall.open} onOpenChange={(open) => !open && setPaywall((p) => (p ? { ...p, open: false } : p))} appId={appId} need={paywall.need} returnFocusTo={fixButton} {...(checkout ? { checkout } : {})} /> : null}
    </article>
  );
}
