"use client";

// While a re-audit runs, the page stays as it is and this small chip shows how far it is. Press it to see the steps.
import { Button } from "@repo/ui/components/button";
import { LoaderCircleIcon } from "lucide-react";
import { useId, useState } from "react";
import { RunProgress } from "@/components/runs/run-progress";
import { useRunProgress } from "@/components/runs/use-run-progress";
import { progressPercent, type RunSnapshot } from "@/lib/runs/progress";
import type { StopAction } from "@/lib/audit/view-model";

type Props = { slug: string; id: string; initial: RunSnapshot; stop: StopAction; preview: boolean };

export function RerunChip({ slug, id, initial, stop, preview }: Props) {
  const panel = useId();
  const [open, setOpen] = useState(false);
  const { snapshot } = useRunProgress({ slug, kind: "scan", id, initial, frozen: preview });
  const percent = progressPercent(snapshot);
  return (
    <div className="flex flex-col gap-3">
      <Button type="button" variant="outline" size="lg" className="h-11 self-start rounded-full" aria-expanded={open} aria-controls={panel} onClick={() => setOpen((value) => !value)}>
        <LoaderCircleIcon aria-hidden className="animate-spin motion-reduce:animate-none" />
        Re-checking… {percent}%
        <span className="sr-only">{open ? " (hide the steps)" : " (show the steps)"}</span>
      </Button>
      <div id={panel} hidden={!open}>
        {open ? <RunProgress slug={slug} id={id} initial={initial} preview={preview} stop={stop} /> : null}
      </div>
    </div>
  );
}
