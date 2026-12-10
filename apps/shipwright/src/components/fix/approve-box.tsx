"use client";

import { Button } from "@repo/ui/components/button";
import { Checkbox } from "@repo/ui/components/checkbox";
import { Label } from "@repo/ui/components/label";
import { unstable_rethrow } from "next/navigation";
import { useId, useState, useTransition, type ReactNode } from "react";
import type { OpenPrResult } from "@/lib/fix/github/open-pr-core";
import type { ApproveAction, FixTarget, OpenPrAction } from "@/lib/fix/view-model";

type Props = {
  status: "awaiting_approval" | "approved";
  target: FixTarget;
  patchSha256: string | null;
  repoPublic: boolean | null;
  approve: ApproveAction;
  openPr: OpenPrAction;
  discard: ReactNode;
};

const PUBLIC_WARNING = "This repository is public: anyone can read the pull request, and the problem it fixes, before you merge it.";
const UNKNOWN_WARNING = "If this repository is public, anyone can read the pull request before you merge it.";

// The decision, for owners and admins. One component for "waiting" and "approved", so what GitHub answered stays on screen when the
// status changes after approval.
export function ApproveBox({ status, target, patchSha256, repoPublic, approve, openPr, discard }: Props) {
  const id = useId();
  const [read, setRead] = useState(false);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<OpenPrResult | null>(null);
  const waiting = status === "awaiting_approval";
  const problem = result && !result.ok ? result : null;

  function press() {
    setResult(null);
    startTransition(async () => {
      try {
        setResult(waiting ? await approve({ ...target, patchSha256: patchSha256 ?? "" }) : await openPr(target));
      } catch (error) {
        unstable_rethrow(error); // a redirect to sign in must still happen
        setResult({ ok: false, message: "We couldn't reach the server. Check your connection and try again." });
      }
    });
  }

  return (
    <section aria-labelledby={`${id}-title`} className="flex flex-col gap-3 rounded-2xl border bg-card p-4 sm:p-6">
      <h2 id={`${id}-title`} className="text-base font-semibold">
        {waiting ? "Your decision" : "Open the pull request"}
      </h2>
      {repoPublic === false ? null : <p className="text-sm text-muted-foreground">{repoPublic ? PUBLIC_WARNING : UNKNOWN_WARNING}</p>}
      {waiting ? (
        <div className="flex items-center gap-2">
          <Checkbox id={`${id}-read`} checked={read} onCheckedChange={(value) => setRead(value === true)} />
          <Label htmlFor={`${id}-read`}>I read the changes</Label>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {problem?.needs === "permissions" && problem.url ? (
          <Button asChild size="sm">
            <a href={problem.url} target="_blank" rel="noopener noreferrer">
              Allow Shipwright to open pull requests
              <span className="sr-only"> (opens on GitHub, in a new tab)</span>
            </a>
          </Button>
        ) : null}
        <Button type="button" size="sm" variant={problem?.needs === "permissions" && problem.url ? "outline" : "default"} onClick={press} disabled={pending || (waiting && !read)} aria-busy={pending}>
          {pending ? "Opening the pull request…" : waiting ? "Approve and open pull request" : "Open pull request"}
        </Button>
        <fieldset disabled={pending} className="contents">
          {discard}
        </fieldset>
      </div>
      {problem ? (
        <p role="alert" className="text-sm text-destructive [overflow-wrap:anywhere]">
          {problem.message}
        </p>
      ) : null}
      <p role="status" className="sr-only">
        {pending ? "Opening the pull request." : result?.ok ? "The pull request is open." : ""}
      </p>
    </section>
  );
}
