"use client";

import { Button } from "@repo/ui/components/button";
import { Checkbox } from "@repo/ui/components/checkbox";
import { Label } from "@repo/ui/components/label";
import { unstable_rethrow } from "next/navigation";
import { useCallback, useId, useState, useTransition, type ReactNode } from "react";
import { RunProgress } from "@/components/runs/run-progress";
import type { ApproveAction, ApproveResult, FixTarget, OpenPrAction, RetryStartAction } from "@/lib/fix/view-model";
import { OPEN_PR_STEP_IDS, type RunSnapshot } from "@/lib/runs/progress";

type Props = {
  status: "awaiting_approval" | "approved";
  target: FixTarget;
  patchSha256: string | null;
  repoPublic: boolean | null;
  approve: ApproveAction;
  retryStart: RetryStartAction;
  openPr: OpenPrAction;
  discard: ReactNode;
  slug: string;
  preview?: boolean;
};

// Until the first read of the database, the card has no steps yet: the job has only just been started.
const JUST_STARTED: RunSnapshot = { scan: { status: "running", startedAt: null, finishedAt: null }, steps: [] };

const PUBLIC_WARNING = "This repository is public: anyone can read the pull request, and the problem it fixes, before you merge it.";
const UNKNOWN_WARNING = "If this repository is public, anyone can read the pull request before you merge it.";

// The decision, for owners and admins. One component for "waiting" and "approved", so what GitHub answered stays on screen when the
// status changes after approval.
export function ApproveBox({ status, target, patchSha256, repoPublic, approve, retryStart, openPr, discard, slug, preview = false }: Props) {
  const id = useId();
  const [read, setRead] = useState(false);
  const [pending, startTransition] = useTransition();
  const [result, setResult] = useState<ApproveResult | null>(null);
  const [running, setRunning] = useState(false); // the open-pr job was just started from this box: show its live card
  // The card ended. If the pull request is open the page shows it. If not (a missing permission, for example), ask once what is wrong:
  // openPr changes nothing in that case, and gives the sentence and the link to fix it.
  const stopRunning = useCallback(() => {
    setRunning(false);
    void openPr(target)
      .then((answer) => {
        if (!answer.ok) setResult(answer);
      })
      .catch(() => undefined);
  }, [openPr, target]);
  const waiting = status === "awaiting_approval";
  const problem = result && !result.ok ? result : null;

  const startFailed = problem?.needs === "start";

  // One place for what any of the three buttons answered. `started` means the workflow has the job: its card shows the steps.
  function take(answer: ApproveResult) {
    setResult(answer);
    if (answer.ok && "started" in answer) setRunning(true);
  }

  function press() {
    setResult(null);
    startTransition(async () => {
      try {
        take(waiting ? await approve({ ...target, patchSha256: patchSha256 ?? "" }) : await openPr(target));
      } catch (error) {
        unstable_rethrow(error); // a redirect to sign in must still happen
        setResult({ ok: false, message: "We couldn't reach the server. Check your connection and try again." });
      }
    });
  }

  // "Retry" after "Approved. Starting the PR failed.": the SAME event id again, so the job can never be started twice.
  function retry() {
    setResult(null);
    startTransition(async () => {
      try {
        take(await retryStart(target));
      } catch (error) {
        unstable_rethrow(error);
        setResult({ ok: false, needs: "start", message: "We couldn't reach the server. Check your connection and try again." });
      }
    });
  }

  if (running) {
    return <RunProgress slug={slug} kind="fix" id={target.fixId} initial={JUST_STARTED} only={OPEN_PR_STEP_IDS} title="Opening your pull request" preview={preview} onEnd={stopRunning} />;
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
        {startFailed ? (
          <Button type="button" size="sm" onClick={retry} disabled={pending} aria-busy={pending}>
            {pending ? "Starting…" : "Retry"}
          </Button>
        ) : (
          <Button type="button" size="sm" variant={problem?.needs === "permissions" && problem.url ? "outline" : "default"} onClick={press} disabled={pending || (waiting && !read)} aria-busy={pending}>
            {pending ? (waiting ? "Approving…" : "Opening the pull request…") : waiting ? "Approve and open pull request" : "Open pull request"}
          </Button>
        )}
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
        {pending ? "Working on it." : result?.ok ? ("started" in result ? "Approved. Opening the pull request." : "The pull request is open.") : ""}
      </p>
    </section>
  );
}
