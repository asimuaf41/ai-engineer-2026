"use client";

import { Button } from "@repo/ui/components/button";

export default function TeamError({ reset }: { error: Error; reset: () => void }) {
  return (
    <div role="alert" className="mx-auto flex w-full max-w-3xl flex-col items-start gap-3 rounded-xl border p-6">
      <h1 className="text-lg font-semibold">We couldn&apos;t load your team</h1>
      <p className="text-sm text-muted-foreground">Please try again in a moment.</p>
      <Button type="button" onClick={reset}>
        Try again
      </Button>
    </div>
  );
}
