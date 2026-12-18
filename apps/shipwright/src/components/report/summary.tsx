import { SCORE_BAND_LABEL, scoreBand, type ReportV1 } from "@repo/ai/shared";
import { cn } from "@repo/ui/lib/utils";
import { BAND_TEXT, deltaWords, scoreAlt, scoreDelta, sinceTiles, whyNot100, type HomeState } from "@/lib/report/home-core";
import { ScoreRing } from "./score-ring";
import { SinceTiles } from "./since-tiles";
import { TrendCard } from "./trend-card";
import { WhyNot100 } from "./why-not-100";

// The big card: the score ring, the band and the change, "Why not 100?", and on the right the since-last-audit numbers with the
// score trend. Used by the app home page and by the public sample report, so both always look the same.
export function Summary({ report, state, appId }: { report: ReportV1; state: HomeState; appId: string }) {
  const now = report.score.now;
  if (now === null) return null;
  const band = scoreBand(now);
  if (band === "unknown") return null;
  const label = SCORE_BAND_LABEL[band];
  const delta = scoreDelta(report.score);
  const why = whyNot100(report);
  return (
    <section
      aria-label="Production score"
      className={cn("grid grid-cols-1 gap-4 rounded-2xl border bg-card p-4 sm:p-6 lg:grid-cols-[1fr_16rem]", state === "all_good" && "shadow-[0_0_48px_-12px_var(--success)]")}
    >
      <div className="flex min-w-0 flex-col gap-5 sm:flex-row sm:items-center">
        <ScoreRing appId={appId} score={now} previous={report.score.previous} lastAuditId={report.lastAudit?.id ?? null} band={band} alt={scoreAlt(report.score, label)} />
        <div className="flex min-w-0 flex-1 flex-col gap-4">
          <p className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
            <span className={cn("text-xl font-semibold", BAND_TEXT[band])}>{label}</span>
            <span className="text-sm text-muted-foreground">
              {delta !== null && delta !== 0 ? <span aria-hidden>{delta > 0 ? "▲ " : "▼ "}</span> : null}
              {deltaWords(delta)}
            </span>
          </p>
          {why ? <WhyNot100 why={why} /> : null}
        </div>
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <SinceTiles tiles={sinceTiles(report)} />
        <TrendCard trend={report.trend} />
      </div>
    </section>
  );
}
