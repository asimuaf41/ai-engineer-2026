// The app home page (Day 20): the founder's score, whether it is getting better, the worst problems, and one click to act.
// A Server Component: everything here is plain data from getReport(). The interactive parts (ring, filter, cards) are client components.
import { Alert, AlertDescription, AlertTitle } from "@repo/ui/components/alert";
import { Button } from "@repo/ui/components/button";
import { CircleAlertIcon, PartyPopperIcon } from "lucide-react";
import Link from "next/link";
import type { ReactNode } from "react";
import { RelativeTime } from "@/components/code-index/relative-time";
import { IndexButton } from "@/components/connect/index-button";
import type { FormAction } from "@/components/connect/types";
import { RunProgress } from "@/components/runs/run-progress";
import { formatUtc } from "@/lib/code-index/view-data";
import type { FixAction, StopAction } from "@/lib/audit/view-model";
import { homeState } from "@/lib/report/home-core";
import type { HomeData } from "@/lib/report/home-types";
import { AppHeading } from "./app-heading";
import { FixedList } from "./fixed-list";
import { IssueGrid } from "./issue-grid";
import { RerunChip } from "./rerun-chip";
import { Summary } from "./summary";

type Props = { data: HomeData; slug: string; appId: string; start: FormAction; stop: StopAction; makeFix: FixAction; preview?: boolean };

export function ReportView({ data, slug, appId, start, stop, makeFix, preview = false }: Props) {
  const { report, button, failedAudit } = data;
  const state = homeState(report);
  const base = `/o/${slug}/apps/${appId}`;

  const runForm = (label: string) => (
    <form action={start}>
      <input type="hidden" name="slug" value={slug} />
      <input type="hidden" name="appId" value={appId} />
      <IndexButton label={label} pendingLabel="Starting the audit…" />
    </form>
  );

  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-8 sm:px-6">
      <AppHeading
        report={report}
        lastAudit={
          report.lastAudit ? (
            <span>
              Last audit <RelativeTime iso={report.lastAudit.finishedAt} fallback={formatUtc(report.lastAudit.finishedAt)} />
            </span>
          ) : null
        }
      >
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {/* Before the first audit the big card below has the button, so there is only one. */}
          {button === "ready" && state !== "never_audited" ? runForm("Run audit again") : null}
          {button === "no_index" && state !== "never_audited" ? (
            <Button type="button" size="lg" className="h-11" disabled aria-describedby="run-note">
              Run audit
            </Button>
          ) : null}
          {button === "running" ? (
            <Button type="button" size="lg" className="h-11" disabled>
              Running…
            </Button>
          ) : null}
          <Button asChild variant="outline" size="lg" className="h-11">
            <Link href={`${base}/audit`}>Audit details</Link>
          </Button>
          <Button asChild variant="outline" size="lg" className="h-11">
            <Link href={`${base}/settings`}>Settings</Link>
          </Button>
          <Button asChild variant="outline" size="lg" className="h-11">
            <Link href={`${base}/billing`}>Billing</Link>
          </Button>
        </div>
      </AppHeading>

      {button === "no_index" && state !== "never_audited" ? (
        <p id="run-note" className="-mt-3 text-sm text-muted-foreground">
          Index your code first.{" "}
          <Link href={`${base}/code`} className="underline underline-offset-4">
            Go to the code index
          </Link>
        </p>
      ) : null}

      {failedAudit ? (
        <Alert variant="warning">
          <CircleAlertIcon aria-hidden />
          <AlertTitle>{failedAudit.canceled ? "The last audit was stopped" : "The last audit failed"}</AlertTitle>
          <AlertDescription>
            <p>
              {failedAudit.reason}
              {report.score.now !== null ? " The score below is from the audit before it." : null}
            </p>
            {button === "ready" && state !== "never_audited" ? <div className="mt-3">{runForm("Run again")}</div> : null}
          </AlertDescription>
        </Alert>
      ) : null}

      {state === "never_audited" ? <NeverAudited button={button} base={base} runForm={runForm} /> : null}

      {state === "first_running" ? (
        data.progress && data.activeScanId ? (
          <RunProgress slug={slug} id={data.activeScanId} initial={data.progress} preview={preview} stop={stop} />
        ) : (
          <p role="status" className="rounded-xl border p-4 text-sm text-muted-foreground">
            Your first audit is starting…
          </p>
        )
      ) : null}

      {state === "re_running" && data.progress && data.activeScanId ? <RerunChip slug={slug} id={data.activeScanId} initial={data.progress} stop={stop} preview={preview} /> : null}

      {report.score.now !== null ? <Summary report={report} state={state} appId={appId} /> : null}

      {state === "all_good" ? (
        <div className="flex items-center gap-3 rounded-2xl border border-success/30 bg-success/10 p-4">
          <PartyPopperIcon aria-hidden className="size-6 shrink-0 text-success" />
          <div>
            <p className="font-medium">No open problems. Nice work.</p>
            <p className="text-sm text-muted-foreground">We check again on your next audit.</p>
          </div>
        </div>
      ) : null}

      {(state === "problems" || state === "re_running") && report.open.length > 0 ? <IssueGrid items={report.open} slug={slug} appId={appId} canFix={data.canFix} makeFix={makeFix} /> : null}

      {/* The progress so far, under the problems. No fixes yet: nothing is drawn. */}
      <FixedList fixed={report.fixed} />
    </div>
  );
}

function NeverAudited({ button, base, runForm }: { button: HomeData["button"]; base: string; runForm: (label: string) => ReactNode }) {
  return (
    <section aria-labelledby="first-check" className="flex flex-col items-start gap-4 rounded-2xl border border-dashed bg-card p-6">
      <div className="flex flex-col gap-1">
        <h2 id="first-check" className="text-lg font-semibold">
          Let’s check your app
        </h2>
        <p className="text-sm text-muted-foreground">
          {button === "ready"
            ? "It takes a few minutes. We run our rule checks, then AI reviewers read your code. Then you get a score out of 100."
            : button === "hidden"
              ? "Ask an owner or admin to run the first audit."
              : button === "no_index"
                ? "Index your code first. An audit reads the searchable copy of your code, and there isn’t a finished one yet."
                : "An audit is already running."}
        </p>
      </div>
      {button === "ready" ? runForm("Run first audit") : null}
      {button === "no_index" ? (
        <Button asChild size="lg" className="h-11">
          <Link href={`${base}/code`}>Go to the code index</Link>
        </Button>
      ) : null}
    </section>
  );
}
