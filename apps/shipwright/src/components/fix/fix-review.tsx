import { Alert, AlertDescription, AlertTitle } from "@repo/ui/components/alert";
import { Badge } from "@repo/ui/components/badge";
import { CircleAlertIcon, ClockIcon, InfoIcon, TriangleAlertIcon } from "lucide-react";
import Link from "next/link";
import { AskExpertButton } from "@/components/audit/ask-expert-button";
import { ProofBadge } from "@/components/audit/proof-badge";
import { RunProgress } from "@/components/runs/run-progress";
import type { ExpertAction, FixAction } from "@/lib/audit/view-model";
import { MAKE_FIX_STEP_IDS, OPEN_PR_STEP_IDS, prJobState } from "@/lib/runs/progress";
import { canDiscard, checkChips, methodLabel, type ApproveAction, type DiscardAction, type FixPageData, type OpenPrAction, type RefreshAction, type RetryStartAction } from "@/lib/fix/view-model";
import { ApproveBox } from "./approve-box";
import { CheckChips } from "./check-chips";
import { DiffView } from "./diff-view";
import { DiscardButton } from "./discard-button";
import { FixBodySkeleton } from "./fix-skeleton";
import { NoteCards } from "./note-cards";
import { RefreshButton } from "./refresh-button";
import { RetryButton } from "./retry-button";
import { StatusPill } from "./status-pill";

const PR_TEXT = {
  opened: "The pull request is open on GitHub.",
  merged: "Merged ✓. Run the audit again to confirm it's fixed.",
  closed: "The pull request was closed without merging, so nothing changed.",
} as const;

// The whole review page, drawn from plain data (the real page reads it as the signed-in person; the design preview uses fake data).
// Plain English first, code second. Nothing in here fetches anything.
type Props = { data: FixPageData; discard: DiscardAction; makeFix: FixAction; askExpert: ExpertAction; approve: ApproveAction; retryStart: RetryStartAction; openPr: OpenPrAction; refresh: RefreshAction; preview?: boolean };

export function FixReview({ data, discard, makeFix, askExpert, approve, retryStart, openPr, refresh, preview = false }: Props) {
  const { status, canManage } = data;
  // An approved fix: is the open-pr job going? Then the live card shows it. If it never started, or stopped, the person sees the box.
  const prJob = status === "approved" && data.progress ? prJobState(data.progress.steps) : "none";
  const target = { slug: data.slug, appId: data.appId, fixId: data.fixId };
  const discardButton = !data.stopped && canDiscard(status, canManage) ? <DiscardButton slug={data.slug} appId={data.appId} fixId={data.fixId} action={discard} /> : null;
  const retry = (label: string) => (data.canRetry ? <RetryButton label={label} slug={data.slug} findingId={data.findingId} action={makeFix} /> : null);

  return (
    <div className="mx-auto flex w-full max-w-3xl min-w-0 flex-col gap-6">
      <header className="flex flex-col items-start gap-3">
        <Link href={`/o/${data.slug}/apps/${data.appId}/audit`} className="text-sm text-muted-foreground underline underline-offset-4">
          Back to the audit
        </Link>
        <h1 className="text-2xl font-semibold tracking-tight [overflow-wrap:anywhere]">{data.title}</h1>
        <div className="flex flex-wrap items-center gap-2">
          <ProofBadge state={data.proof} />
          <StatusPill status={status} />
          <Badge variant="outline">{methodLabel(data.method)}</Badge>
        </div>
      </header>

      {status === "generating" ? (
        <>
          {data.progress ? (
            <RunProgress slug={data.slug} kind="fix" id={data.fixId} initial={data.progress} only={MAKE_FIX_STEP_IDS} title="Making your fix" preview={preview} />
          ) : (
            <div role="status" className="flex items-start gap-2 text-sm text-muted-foreground">
              <ClockIcon aria-hidden className="mt-0.5 size-4 shrink-0" />
              <div>Making your fix… {data.method === "agent" ? "The AI is reading your code, which can take up to 2 minutes. " : ""}</div>
            </div>
          )}
          <FixBodySkeleton />
        </>
      ) : null}

      {status === "failed" ? (
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden />
          <AlertTitle>This fix could not be made</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3 [overflow-wrap:anywhere]">
            <p>{data.error ?? "Something went wrong. Nothing was changed."}</p>
            <div className="flex flex-wrap gap-2">
              {retry(data.retryWithAI ? "Suggest a fix (AI)" : "Try again")}
              {data.method === "agent" ? <AskExpertButton slug={data.slug} findingId={data.findingId} title={data.title} action={askExpert} /> : null}
              {discardButton}
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      {status === "stale" ? (
        <Alert variant="warning">
          <TriangleAlertIcon aria-hidden />
          <AlertTitle>Your code changed since this fix was made</AlertTitle>
          <AlertDescription className="flex flex-col items-start gap-3 [overflow-wrap:anywhere]">
            <p>{data.error ?? "Make a new fix from your latest code."}</p>
            <div className="flex flex-wrap gap-2">
              {retry("Make a new fix")}
              {discardButton}
            </div>
          </AlertDescription>
        </Alert>
      ) : null}

      {status === "discarded" ? (
        <Alert>
          <InfoIcon aria-hidden />
          <AlertTitle>This fix was discarded</AlertTitle>
          <AlertDescription>Nothing on GitHub changed.</AlertDescription>
        </Alert>
      ) : null}

      {status === "approved" && prJob === "running" && data.progress ? (
        <RunProgress slug={data.slug} kind="fix" id={data.fixId} initial={data.progress} only={OPEN_PR_STEP_IDS} title="Opening your pull request" preview={preview} />
      ) : null}

      {status === "approved" && prJob !== "running" ? (
        <Alert variant="success">
          <InfoIcon aria-hidden />
          <AlertTitle>Approved. The pull request is not open yet.</AlertTitle>
          {canManage ? null : <AlertDescription>An admin can open it.</AlertDescription>}
        </Alert>
      ) : null}

      {status === "opened" || status === "merged" || status === "closed" ? (
        <Alert variant={status === "merged" ? "success" : "default"}>
          <InfoIcon aria-hidden />
          <AlertTitle>{PR_TEXT[status]}</AlertTitle>
          <AlertDescription className="mt-2 flex flex-col items-start gap-3">
            {data.prUrl ? (
              <a href={data.prUrl} target="_blank" rel="noopener noreferrer" className="underline underline-offset-4">
                View on GitHub <span aria-hidden>↗</span>
                <span className="sr-only"> (opens in a new tab)</span>
              </a>
            ) : (
              "We don't have a link to it."
            )}
            {status === "opened" ? <RefreshButton target={target} action={refresh} /> : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {data.unreadable ? (
        <Alert variant="destructive">
          <CircleAlertIcon aria-hidden />
          <AlertTitle>We can’t show all of this fix</AlertTitle>
          <AlertDescription>Part of what was saved can’t be read, so it can’t be approved. Discard it and make a new one.</AlertDescription>
        </Alert>
      ) : null}

      {status === "generating" ? null : (
        <>
          {data.note ? <NoteCards note={data.note} risk={data.risk} /> : null}
          {data.checks ? <CheckChips chips={checkChips(data.checks)} /> : null}
          {data.flags.length > 0 ? (
            <Alert variant="warning">
              <TriangleAlertIcon aria-hidden />
              <AlertTitle>Look carefully at</AlertTitle>
              <AlertDescription>
                <ul className="flex list-disc flex-col gap-1 pl-4 [overflow-wrap:anywhere]">
                  {data.flags.map((flag) => (
                    <li key={flag}>{flag}</li>
                  ))}
                </ul>
              </AlertDescription>
            </Alert>
          ) : null}
          {/* A failed fix has no saved code, and the message above already says why. */}
          {data.diff || status !== "failed" ? (
            <section aria-labelledby="changes" className="flex min-w-0 flex-col gap-2">
              <h2 id="changes" className="text-lg font-semibold">
                The changes
              </h2>
              {data.diff ? <DiffView diff={data.diff} /> : <p className="rounded-2xl border bg-card p-6 text-sm text-muted-foreground">There are no changes to show for this fix.</p>}
            </section>
          ) : null}
          {status === "awaiting_approval" || status === "approved" ? (
            canManage ? (
              data.unreadable ? (
                <div>{discardButton}</div>
              ) : prJob === "running" ? null : (
                <ApproveBox status={status} target={target} patchSha256={data.patchSha256} repoPublic={data.repoPublic} approve={approve} retryStart={retryStart} openPr={openPr} discard={discardButton} slug={data.slug} preview={preview} />
              )
            ) : status === "awaiting_approval" ? (
              <p role="status" className="rounded-2xl border bg-card p-4 text-sm text-muted-foreground">
                Waiting for an admin to approve.
              </p>
            ) : null
          ) : null}
        </>
      )}
    </div>
  );
}
