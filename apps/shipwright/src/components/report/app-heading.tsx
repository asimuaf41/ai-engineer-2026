import type { ReportV1 } from "@repo/ai/shared";
import type { ReactNode } from "react";

// The top of the app home page and of the public sample report: the app's name, its repo, and when it was last checked.
// `lastAudit` is passed in because the two pages print it differently: the dashboard says "2 h ago" (after load), the
// static sample page prints a fixed date. `children` is the row of buttons on the right (the sample page has none).
export function AppHeading({ report, lastAudit, children }: { report: Pick<ReportV1, "app">; lastAudit: ReactNode; children?: ReactNode }) {
  return (
    <header className="flex flex-col gap-3 sm:flex-row sm:items-end sm:justify-between">
      <div className="flex min-w-0 flex-col gap-1">
        <p className="text-sm text-muted-foreground">App overview</p>
        <h1 className="text-3xl font-semibold tracking-tight [overflow-wrap:anywhere]">{report.app.name}</h1>
        <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {report.app.repo ? <span>{report.app.repo}</span> : null}
          {report.app.repo && lastAudit ? " · " : null}
          {lastAudit}
        </p>
      </div>
      {children}
    </header>
  );
}
