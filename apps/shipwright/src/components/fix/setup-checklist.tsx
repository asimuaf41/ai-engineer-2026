"use client";

import { Checkbox } from "@repo/ui/components/checkbox";
import { Label } from "@repo/ui/components/label";
import { useId } from "react";

// "Before you merge": ticks help the reader keep their place. They are not saved and they do not unlock anything.
export function SetupChecklist({ steps }: { steps: string[] }) {
  const id = useId();
  return (
    <ul className="flex flex-col gap-2">
      {steps.map((step, index) => (
        <li key={step} className="flex items-start gap-2">
          <Checkbox id={`${id}-${index}`} className="mt-0.5" />
          <Label htmlFor={`${id}-${index}`} className="min-w-0 leading-5 font-normal [overflow-wrap:anywhere]">
            {step}
          </Label>
        </li>
      ))}
    </ul>
  );
}
