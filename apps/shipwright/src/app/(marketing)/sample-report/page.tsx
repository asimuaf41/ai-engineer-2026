import { DEMO_REPORT } from "@repo/ai/shared";
import type { Metadata } from "next";
import Link from "next/link";
import { AppHeading } from "@/components/report/app-heading";
import { FixedList } from "@/components/report/fixed-list";
import { LocalIssueGrid } from "@/components/report/issue-grid";
import { Summary } from "@/components/report/summary";
import { homeState } from "@/lib/report/home-core";
import { formatDay } from "@/lib/report/progress-core";

// The same dashboard a founder sees, fed with the demo report. Fully static: no database, no sign-in, no server actions. It is
// built once, so nothing on it may depend on "now" (dates are fixed, "x ago" is never printed).
export const dynamic = "force-static";

export const metadata: Metadata = {
  title: "Sample report",
  description: "See what a Shipwright report looks like: the production score, what is still open, and what Shipwright already fixed, in a sample AI-built app.",
};

export default function Page() {
  const report = DEMO_REPORT;
  const state = homeState(report);
  return (
    <div className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-8 sm:px-6">
      <section aria-label="About this page" className="flex flex-col gap-1 rounded-xl border border-brand/30 bg-brand/10 p-4 text-sm sm:flex-row sm:items-center sm:justify-between sm:gap-4">
        <p>Sample report for a demo app.</p>
        <Link href="/pricing" className="inline-flex min-h-11 items-center rounded-sm font-medium underline underline-offset-4 outline-none focus-visible:ring-3 focus-visible:ring-ring/50">
          Run a free scan on yours <span aria-hidden>&nbsp;→</span>
        </Link>
      </section>

      <AppHeading
        report={report}
        lastAudit={
          report.lastAudit ? (
            <span>
              Last audit <time dateTime={report.lastAudit.finishedAt}>{formatDay(report.lastAudit.finishedAt)}</time>
            </span>
          ) : null
        }
      />

      <Summary report={report} state={state} appId={report.app.id} />
      <LocalIssueGrid items={report.open} slug="sample" appId={report.app.id} canFix sample />
      <FixedList fixed={report.fixed} />
    </div>
  );
}
