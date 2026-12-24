import { Alert, AlertDescription, AlertTitle } from "@repo/ui/components/alert";
import { Button } from "@repo/ui/components/button";
import { CircleAlertIcon } from "lucide-react";
import Link from "next/link";
import { RelativeTime } from "@/components/code-index/relative-time";
import { ConnectAlert } from "@/components/connect/connect-alert";
import { IndexButton } from "@/components/connect/index-button";
import type { FormAction } from "@/components/connect/types";
import { RunProgress } from "@/components/runs/run-progress";
import { LocalDate } from "@/components/billing/local-date";
import { connectErrorFor } from "@/lib/connect/errors";
import { formatUtc, shortSha } from "@/lib/code-index/view-data";
import type { AuditPageData } from "@/lib/audit/view";
import { AREA_LABEL, groupBySeverity, liveHeader, runButtonState, severityCounts, splitDismissed, type ExpertAction, type FixAction, type RecheckAction, type StatusAction, type StopAction } from "@/lib/audit/view-model";
import { AgentCards } from "./agent-cards";
import { FindingCard } from "./finding-card";
import { ScoreBlock } from "./score-block";

const SEVERITY_TITLE = { critical: "Critical", high: "High", medium: "Medium", low: "Low" } as const;

const WHAT_WE_CHECK = [
  [AREA_LABEL.security, "Webhooks that don't check who calls them, pages open to strangers, keys left in the code."],
  [AREA_LABEL.rls, "Whether your database stops one user from reading or changing another user's rows."],
  [AREA_LABEL.performance, "Queries that get slow as you grow, and missing indexes."],
  [AREA_LABEL.ai_cost, "AI calls with no limit, so one visitor can run up your bill."],
  [AREA_LABEL.supabase_config, "Sign-in settings: email confirmation, password rules and where people are sent after signing in."],
] as const;

// The whole Audit page, drawn from plain data (the real page reads it as the signed-in person; the design preview uses fake data).
// Nothing in here fetches anything. Owners and admins get the Run button; every member can read and dismiss.
export function AuditView({ data, errorValue, nextFreeAuditAt = null, start, stop, setStatus, askExpert, recheck, makeFix, preview = false }: { preview?: boolean; stop: StopAction; makeFix: FixAction; data: AuditPageData; errorValue?: unknown; nextFreeAuditAt?: string | null; start: FormAction; setStatus: StatusAction; askExpert: ExpertAction; recheck: RecheckAction }) {
  const { scan } = data;
  const active = scan !== null && (scan.status === "running" || scan.status === "queued") && !scan.stopped;
  const finished = scan !== null && scan.status === "succeeded";
  const failed = scan !== null && scan.status === "failed";
  const canceled = scan !== null && scan.status === "canceled";
  const button = runButtonState({ canManage: data.canManage, hasReadyIndex: data.hasReadyIndex, scan });
  const error = connectErrorFor(errorValue);
  const { active: open, dismissed } = splitDismissed(data.findings);
  const groups = groupBySeverity(open);
  const when = scan ? (scan.finishedAt ?? scan.startedAt) : null;
  const codePage = `/o/${data.slug}/apps/${data.appId}/code`;
  const settingsPage = `/o/${data.slug}/apps/${data.appId}/settings`;
  const live = liveHeader({ enabled: data.liveEnabled, active, scan, provenCount: open.filter((finding) => finding.status === "proven").length });
  const card = { slug: data.slug, appId: data.appId, canManage: data.canManage, makeFix, repoFullName: data.repoFullName, setStatus, askExpert, recheck: data.canManage && data.liveEnabled ? recheck : null };

  const runForm = (label: string) => (
    <form action={start}>
      <input type="hidden" name="slug" value={data.slug} />
      <input type="hidden" name="appId" value={data.appId} />
      <IndexButton label={label} pendingLabel="Starting the audit…" />
    </form>
  );

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
        <div className="flex min-w-0 flex-col gap-2">
          <p className="text-sm text-muted-foreground">Audit</p>
          <h1 className="text-3xl font-semibold tracking-tight [overflow-wrap:anywhere]">{data.repoFullName}</h1>
          {scan?.commitSha ? (
            <p className="text-sm text-muted-foreground">
              Audit of commit <code className="font-mono text-foreground">{shortSha(scan.commitSha)}</code>
              {when ? (
                <>
                  {" · "}
                  <RelativeTime iso={when} fallback={formatUtc(when)} />
                </>
              ) : null}
            </p>
          ) : null}
          <p className="text-sm text-muted-foreground">
            {live.text}
            {live.setUp ? (
              <>
                {" · "}
                <Link href={settingsPage} className="text-foreground underline underline-offset-4">
                  Set them up <span aria-hidden>→</span>
                </Link>
              </>
            ) : null}
          </p>
          {live.message ? <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{live.message}</p> : null}
        </div>
        <div className="flex shrink-0 flex-col items-start gap-2 sm:items-end">
          <div className="flex flex-wrap items-center gap-2">
            {button === "ready" ? runForm(failed || canceled ? "Run again" : scan ? "Run audit again" : "Run audit") : null}
            {button === "running" ? (
              <Button type="button" size="lg" className="h-11" disabled aria-describedby="run-note">
                Running…
              </Button>
            ) : null}
            {button === "no_index" || button === "cooldown" ? (
              <Button type="button" size="lg" className="h-11" disabled aria-describedby="run-note">
                Run audit
              </Button>
            ) : null}
            <Button asChild variant="outline" size="lg" className="h-11">
              <Link href={codePage}>Code index</Link>
            </Button>
            <Button asChild variant="outline" size="lg" className="h-11">
              <Link href={settingsPage}>Settings</Link>
            </Button>
          </div>
          {button === "no_index" ? (
            <p id="run-note" className="text-sm text-muted-foreground">
              Index your code first. <Link href={codePage} className="underline underline-offset-4">Go to the code index</Link>
            </p>
          ) : null}
          {button === "cooldown" ? (
            <p id="run-note" className="text-sm text-muted-foreground">
              The last audit was lost. You can run it again in a moment.
            </p>
          ) : null}
          {button === "running" ? (
            <p id="run-note" className="text-sm text-muted-foreground">
              An audit is running. You don’t need to start it again.
            </p>
          ) : null}
        </div>
      </header>

      {error ? <ConnectAlert error={error} retryHref={null} /> : null}
      {error && (error.code === "needs_plan" || error.code === "audit_limit") ? (
        <p className="-mt-3 text-sm text-muted-foreground">
          {error.code === "audit_limit" && nextFreeAuditAt ? (
            <>
              Your next free audit is on <LocalDate iso={nextFreeAuditAt} />.{" "}
            </>
          ) : null}
          <Link href={`/o/${data.slug}/apps/${data.appId}/billing`} className="underline underline-offset-4">
            See plans for this app
          </Link>
        </p>
      ) : null}

      {scan === null ? (
        <section className="flex flex-col items-start gap-4 rounded-2xl border bg-card p-4 sm:p-6" aria-labelledby="first-audit">
          <div className="flex flex-col gap-1">
            <h2 id="first-audit" className="text-lg font-semibold">
              Run your first audit
            </h2>
            <p className="text-sm text-muted-foreground">
              {data.hasReadyIndex
                ? data.canManage
                  ? "It takes a few minutes. We run our rule checks, then five AI reviewers read your code."
                  : "Ask an owner or admin to run the first audit."
                : "An audit reads the searchable copy of your code, and there isn’t a finished one yet."}
            </p>
          </div>
          <dl className="grid w-full grid-cols-1 gap-3 sm:grid-cols-2">
            {WHAT_WE_CHECK.map(([name, what]) => (
              <div key={name} className="rounded-xl border bg-background p-3">
                <dt className="font-medium">{name}</dt>
                <dd className="text-sm text-muted-foreground">{what}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : (
        <>
          {active && data.progress ? <RunProgress slug={data.slug} id={scan.id} initial={data.progress} preview={preview} stop={stop} /> : null}
          {scan.stopped ? (
            <Alert variant="warning">
              <CircleAlertIcon aria-hidden />
              <AlertTitle>This audit stopped unexpectedly</AlertTitle>
              <AlertDescription>
                <p>It showed no sign of life for 20 minutes. What was saved before that is shown below.</p>
                {button === "ready" ? <div className="mt-3">{runForm("Run again")}</div> : null}
              </AlertDescription>
            </Alert>
          ) : null}
          {canceled ? (
            <Alert>
              <CircleAlertIcon aria-hidden />
              <AlertTitle>Stopped by a team member</AlertTitle>
              <AlertDescription>
                <p>Findings saved before it stopped are shown below. There is no new score.</p>
                {button === "ready" ? <div className="mt-3">{runForm("Run again")}</div> : null}
              </AlertDescription>
            </Alert>
          ) : null}
          {failed ? (
            <Alert variant="destructive">
              <CircleAlertIcon aria-hidden />
              <AlertTitle>The audit didn’t finish</AlertTitle>
              <AlertDescription>
                <p>{scan.error ?? "Something went wrong. Nothing was lost: please run it again."}</p>
                {button === "ready" ? <div className="mt-3">{runForm("Run again")}</div> : null}
              </AlertDescription>
            </Alert>
          ) : null}

          {finished && scan.score !== null ? <ScoreBlock score={scan.score} counts={severityCounts(open)} /> : null}
          {finished && data.agents.some((agent) => agent.status === "failed" || agent.status === "skipped") ? (
            <Alert variant="warning">
              <CircleAlertIcon aria-hidden />
              <AlertTitle>Some checks didn’t run</AlertTitle>
              <AlertDescription>This score only covers the checks that finished. The list below shows which ones didn’t, so “no findings” in an area that didn’t run does not mean it is fine.</AlertDescription>
            </Alert>
          ) : null}

          {/* While the audit is going, the live card above already shows every review: the cards come back with the result. */}
          {active ? null : <AgentCards agents={data.agents} stopped={scan.stopped} />}

          <section aria-labelledby="findings-title" className="flex flex-col gap-4">
            <h2 id="findings-title" tabIndex={-1} className="text-lg font-semibold outline-none">
              Findings ({open.length})
            </h2>
            {data.findingsTruncated ? (
              <p className="text-sm text-muted-foreground">There are more findings than we can show here. These are the first {data.findings.length}, the most serious first.</p>
            ) : null}
            {groups.length === 0 ? (
              <p className="rounded-2xl border bg-card p-6 text-sm text-muted-foreground">
                {active ? "Nothing yet. Findings appear here as they are saved." : finished ? "No open findings. That is a good result." : "No findings were saved."}
              </p>
            ) : (
              // No entrance animation here: it starts the cards invisible until JavaScript runs, and a long group could stay that way.
              groups.map((group) => (
                <div key={group.severity} className="flex flex-col gap-3">
                  <h3 className="text-base font-semibold">
                    {SEVERITY_TITLE[group.severity]} ({group.findings.length})
                  </h3>
                  <div className="grid grid-cols-1 gap-3">
                    {group.findings.map((finding) => (
                      <FindingCard key={finding.id} finding={finding} commitSha={scan.commitSha} {...card} />
                    ))}
                  </div>
                </div>
              ))
            )}
            {dismissed.length > 0 ? (
              <details className="rounded-2xl border bg-card p-4">
                <summary className="w-fit cursor-pointer rounded-sm font-medium focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">Dismissed ({dismissed.length})</summary>
                <div className="mt-3 grid grid-cols-1 gap-3">
                  <h3 className="sr-only">Dismissed findings</h3>
                  {dismissed.map((finding) => (
                    <FindingCard key={finding.id} finding={finding} commitSha={scan.commitSha} {...card} />
                  ))}
                </div>
              </details>
            ) : null}
          </section>
        </>
      )}
    </div>
  );
}
