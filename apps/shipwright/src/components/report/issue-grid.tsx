"use client";

// The filter chips and the cards. The chosen area lives in the address (?area=security), so a link or a reload keeps it.
// Motion: cards slide into their new place when you filter (only with few cards on screen: every card measured on every filter
// costs real time), a card that leaves the list (filtered out, or a problem that got fixed) fades out, and the whole list fades up ONCE when the page
// opens. No stagger. With "reduce motion" nothing moves.
import { duration, ease, fadeUp } from "@repo/ui/lib/motion";
import { AnimatePresence, motion, useReducedMotion } from "motion/react";
import { useEffect, useState } from "react";
import { NuqsAdapter } from "nuqs/adapters/next/app";
import { parseAsStringLiteral, useQueryState } from "nuqs";
import type { FixAction } from "@/lib/audit/view-model";
import { AREA_CHIPS, AREA_IDS, AREA_PLAIN, areaCounts, filterByArea, layoutAnimates, type Area, type OpenItem } from "@/lib/report/home-core";
import { IssueCard } from "./issue-card";

type Props = { items: OpenItem[]; slug: string; appId: string; canFix: boolean; makeFix?: FixAction; sample?: boolean };
type ViewProps = Props & { area: Area | null; setArea: (area: Area | null) => void };

// The dashboard keeps the chosen area in the address, so a link or a reload keeps it.
export function IssueGrid(props: Props) {
  // This page sits outside the dashboard layout that provides nuqs, so it brings its own.
  return (
    <NuqsAdapter>
      <UrlGrid {...props} />
    </NuqsAdapter>
  );
}

function UrlGrid(props: Props) {
  const [area, setArea] = useQueryState("area", parseAsStringLiteral(AREA_IDS).withOptions({ scroll: false, history: "replace" }));
  return <GridView {...props} area={area} setArea={(next) => void setArea(next)} />;
}

// The public sample report is a fully static page. Reading the address (nuqs) would stop it from being prerendered with its cards in
// the HTML, so there the chosen area is plain state: the chips work, the address does not change.
export function LocalIssueGrid(props: Props) {
  const [area, setArea] = useState<Area | null>(null);
  return <GridView {...props} area={area} setArea={setArea} />;
}

function GridView({ items, slug, appId, canFix, makeFix, sample = false, area, setArea }: ViewProps) {
  const reduce = useReducedMotion() ?? false;
  const counts = areaCounts(items);
  const visible = filterByArea(items, area);
  const move = layoutAnimates(visible.length, reduce);

  // A "Why not 100?" link points at a card (#finding-<id>). If a chip hides that card, show everything first, then jump to it.
  // The browser only fires "hashchange" when the hash CHANGES, so a second click on the same link (after a chip hid the card again)
  // would do nothing. That is why a click on such a link is handled too.
  useEffect(() => {
    const jump = (id: string) => {
      if (!id.startsWith("finding-")) return;
      const target = items.find((item) => `finding-${item.id}` === id);
      if (target && area !== null && target.area !== area) setArea(null);
      // Two frames: the first lets the cards come back, the second finds the card in its place.
      requestAnimationFrame(() => requestAnimationFrame(() => document.getElementById(id)?.scrollIntoView({ block: "center", behavior: reduce ? "auto" : "smooth" })));
    };
    const onHash = () => jump(decodeURIComponent(window.location.hash.slice(1)));
    const onClick = (event: MouseEvent) => {
      const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href^="#finding-"]') : null;
      if (link) jump(decodeURIComponent((link.getAttribute("href") ?? "").slice(1)));
    };
    window.addEventListener("hashchange", onHash);
    document.addEventListener("click", onClick);
    return () => {
      window.removeEventListener("hashchange", onHash);
      document.removeEventListener("click", onClick);
    };
  }, [area, items, reduce, setArea]);

  const chip = "inline-flex h-11 items-center gap-1.5 rounded-full border px-4 text-sm font-medium outline-none transition-colors focus-visible:ring-3 focus-visible:ring-ring/50 aria-pressed:border-brand aria-pressed:bg-brand/10 hover:bg-accent";
  return (
    <section aria-labelledby="problems-title" className="flex flex-col gap-4">
      <h2 id="problems-title" className="text-lg font-semibold">
        Open problems
      </h2>
      <div role="group" aria-label="Filter by area" className="flex flex-wrap gap-2">
        <button type="button" aria-pressed={area === null} onClick={() => setArea(null)} className={chip}>
          All <span className="tabular-nums text-muted-foreground">{items.length}</span>
        </button>
        {AREA_CHIPS.map((entry) => (
          <button key={entry.id} type="button" aria-pressed={area === entry.id} onClick={() => setArea(entry.id)} className={chip}>
            {entry.label} <span className="tabular-nums text-muted-foreground">{counts[entry.id]}</span>
          </button>
        ))}
      </div>
      {/* Said to screen readers when the filter changes. */}
      <p role="status" className="sr-only">
        {area === null ? `Showing all ${items.length} open problems.` : `Showing ${visible.length} ${AREA_PLAIN[area]} problems.`}
      </p>

      <motion.div initial={reduce ? false : "hidden"} animate="visible" variants={fadeUp} transition={{ duration: duration.slow, ease: ease.out }}>
        {visible.length === 0 ? (
          <div className="rounded-xl border border-dashed p-8 text-center">
            <p className="font-medium">{area === null ? "No open problems." : `No ${AREA_PLAIN[area]} problems. 🎉`}</p>
            <p className="text-sm text-muted-foreground">{area === null ? "Nice work." : "Pick another area to see the rest."}</p>
          </div>
        ) : (
          <ul className="relative grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
            <AnimatePresence initial={false} mode="popLayout">
              {visible.map((item) => (
                <motion.li
                  key={item.id}
                  layout={move}
                  className="min-w-0"
                  {...(reduce ? {} : { exit: { opacity: 0, transition: { duration: duration.fast, ease: ease.in } } })}
                >
                  <IssueCard item={item} slug={slug} appId={appId} canFix={canFix} makeFix={makeFix} sample={sample} />
                </motion.li>
              ))}
            </AnimatePresence>
          </ul>
        )}
      </motion.div>
    </section>
  );
}
