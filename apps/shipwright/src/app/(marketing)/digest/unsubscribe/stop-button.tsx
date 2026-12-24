"use client";

// The only client part of the page: the button says "Stopping…" while the form is sent, so nobody clicks twice.
import { Button } from "@repo/ui/components/button";
import { useFormStatus } from "react-dom";

export function StopButton() {
  const { pending } = useFormStatus();
  return (
    <Button type="submit" disabled={pending} className="min-h-11">
      {pending ? "Stopping…" : "Stop weekly emails"}
    </Button>
  );
}
