"use client";

import { Button } from "@repo/ui/components/button";
import { useFormStatus } from "react-dom";

export function AcceptButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" size="lg" className="h-11 w-full" disabled={pending} aria-busy={pending}>
      {pending ? "Joining…" : "Accept invite"}
    </Button>
  );
}
