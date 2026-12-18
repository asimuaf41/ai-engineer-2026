import { cn } from "@repo/ui/lib/utils";
import type { Tiles } from "@/lib/report/home-core";

// Three small numbers since the last audit. A number is never shown without its word.
export function SinceTiles({ tiles }: { tiles: Tiles }) {
  const items = [
    { label: "New", value: tiles.newCount, tone: tiles.newCount > 0 ? "text-high" : "" },
    { label: "Fixed", value: tiles.fixedCount, tone: tiles.fixedCount > 0 ? "text-success" : "" },
    { label: "Still open", value: tiles.openCount, tone: "" },
  ];
  return (
    <dl aria-label="Since the last audit" className="grid grid-cols-3 gap-2">
      {items.map((item) => (
        <div key={item.label} className="flex min-w-0 flex-col gap-0.5 rounded-xl border bg-card px-2.5 py-2.5">
          <dt className="text-xs text-muted-foreground">{item.label}</dt>
          <dd className={cn("text-2xl font-semibold tabular-nums", item.tone)}>{item.value}</dd>
        </div>
      ))}
    </dl>
  );
}
