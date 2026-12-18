import type { WhyNot100 } from "@/lib/report/home-core";

// "Why not 100?" The biggest open problems and the points each one costs. They add up to what is missing from 100.
// Each row links to its card on the same page (#finding-<id>).
export function WhyNot100({ why }: { why: WhyNot100 }) {
  return (
    <section aria-labelledby="why-not-100" className="flex min-w-0 flex-col gap-2">
      <h2 id="why-not-100" className="text-sm font-medium">
        Why not 100?
      </h2>
      <ul className="flex flex-col gap-1.5">
        {why.rows.map((row) => (
          <li key={row.id} className="flex min-w-0 items-baseline gap-2 text-sm">
            <span className="shrink-0 font-medium tabular-nums">
              <span aria-hidden>−{row.points}</span>
              <span className="sr-only">minus {row.points} points:</span>
            </span>
            <a href={`#finding-${row.id}`} className="line-clamp-2 min-w-0 rounded-sm underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-ring">
              {row.title}
            </a>
          </li>
        ))}
        {why.moreCount > 0 ? (
          <li className="text-sm text-muted-foreground">
            +{why.moreCount} more (−{why.morePoints} points)
          </li>
        ) : null}
        {why.otherPoints > 0 ? <li className="text-sm text-muted-foreground">Other problems not listed here: −{why.otherPoints} points</li> : null}
      </ul>
    </section>
  );
}
