import { Badge } from "@repo/ui/components/badge";
import { AnimatedNumber } from "@repo/ui/motion/animated-number";
import { SEVERITIES, type Severity } from "@/lib/audit/view-model";

const WORD: Record<Severity, string> = { critical: "critical", high: "high", medium: "medium", low: "low" };

// The production score of the latest finished audit (same look as the score on the Ask page) and how many open findings of each severity.
// The number counts up once; with reduced motion it simply shows the value.
export function ScoreBlock({ score, counts }: { score: number; counts: Record<Severity, number> }) {
  return (
    <section aria-label="Production score" className="flex flex-col gap-4 rounded-2xl border bg-card p-4 sm:flex-row sm:items-center sm:justify-between sm:p-6">
      <div className="flex flex-col gap-1">
        <p className="text-sm font-medium">Production score</p>
        <p className="flex items-baseline gap-1">
          <AnimatedNumber value={score} className="text-h1 leading-12 font-semibold" />
          <span className="text-muted-foreground">/100</span>
        </p>
      </div>
      <ul aria-label="Open findings by severity" className="flex flex-wrap gap-2">
        {SEVERITIES.map((severity) => (
          <li key={severity}>
            <Badge variant={counts[severity] > 0 ? severity : "outline"} className="h-7 px-3 text-sm">
              {counts[severity]} {WORD[severity]}
            </Badge>
          </li>
        ))}
      </ul>
    </section>
  );
}
