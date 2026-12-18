import { Sparkline } from "@repo/ui/motion/sparkline";
import { cleanTrend, formatDay, trendSummary, type TrendPoint } from "@/lib/report/progress-core";

// The score over time: a small line that draws itself once, and in words "57 → 80 since your first audit (3 weeks)".
// The line is only a picture (the SVG is hidden from screen readers), so the same facts are also in a visually hidden list:
// one line per audit with its day and score. With one audit there is no trend yet, and the card says when it will show.
export function TrendCard({ trend }: { trend: readonly TrendPoint[] }) {
  // The line, the words and the list all use the same cleaned audits, so they can never disagree.
  const points = cleanTrend(trend);
  const summary = trendSummary(points);
  return (
    <section aria-labelledby="trend-title" className="flex min-w-0 flex-col gap-2 rounded-xl border bg-card px-3 py-2.5">
      <h2 id="trend-title" className="text-xs font-normal text-muted-foreground">
        Your trend
      </h2>
      {summary ? (
        <>
          <p className="text-sm">
            <span className="font-semibold tabular-nums">
              {summary.from} → {summary.to}
            </span>{" "}
            since your first audit ({summary.spanWords})
          </p>
          <Sparkline values={points.map((point) => point.score)} color={summary.to >= summary.from ? "var(--success)" : "var(--critical)"} className="h-12" />
          <ol className="sr-only">
            {points.map((point) => (
              <li key={point.scanId}>
                {formatDay(point.at)}: {point.score} out of 100
              </li>
            ))}
          </ol>
        </>
      ) : (
        <p className="text-sm text-muted-foreground">Your trend shows after the next audit.</p>
      )}
    </section>
  );
}
