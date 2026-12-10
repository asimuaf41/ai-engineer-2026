import { Badge } from "@repo/ui/components/badge";
import { Stagger, StaggerItem } from "@repo/ui/motion/stagger";
import { CheckIcon, EyeIcon, XIcon } from "lucide-react";
import type { CheckChip } from "@/lib/fix/view-model";

const LOOK = { good: { variant: "success", Icon: CheckIcon }, bad: { variant: "critical", Icon: XIcon }, neutral: { variant: "outline", Icon: EyeIcon } } as const;

// What our own checks found, fading in one after another. The words say it; the icon and color only help.
export function CheckChips({ chips }: { chips: CheckChip[] }) {
  return (
    <Stagger interval={0.12} role="list" aria-label="Our checks" className="flex flex-wrap gap-2">
      {chips.map(({ label, tone }) => {
        const { variant, Icon } = LOOK[tone];
        return (
          <StaggerItem key={label} role="listitem">
            <Badge variant={variant}>
              <Icon aria-hidden data-icon="inline-start" />
              {label}
            </Badge>
          </StaggerItem>
        );
      })}
    </Stagger>
  );
}
