"use client";

import { Button } from "@repo/ui/components/button";
import { useState } from "react";

// Copies a piece of text. If the browser refuses (no permission, not https), say so, so nobody thinks they have it.
export function CopyButton({ text, label }: { text: string; label: string }) {
  const [said, setSaid] = useState("");
  async function copy() {
    try {
      await navigator.clipboard.writeText(text);
      setSaid("Copied");
    } catch {
      setSaid("Couldn't copy. Select the text instead.");
    }
  }
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Button type="button" variant="outline" size="sm" onClick={copy} aria-label={label}>
        Copy
      </Button>
      <span role="status" className="text-xs text-muted-foreground">
        {said}
      </span>
    </div>
  );
}
