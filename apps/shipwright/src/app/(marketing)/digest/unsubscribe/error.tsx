"use client";

import { Button } from "@repo/ui/components/button";

// Shown if the unsubscribe page itself fails to load. The real error stays in the server log; the link in the email still works later.
export default function UnsubscribeError({ retry }: { error: Error & { digest?: string }; retry: () => void }) {
  return (
    <main className="mx-auto flex min-h-[60vh] max-w-md flex-col items-start justify-center gap-4 px-4">
      <div role="alert" className="space-y-2">
        <h1 className="text-h2 font-semibold">We could not load this page</h1>
        <p className="text-muted-foreground">Something went wrong on our side. Try again, or use the link in your email later.</p>
      </div>
      <Button onClick={retry} className="min-h-11">
        Try again
      </Button>
    </main>
  );
}
