import { Badge } from "@repo/ui/components/badge";
import { Card, CardAction, CardContent, CardFooter, CardHeader } from "@repo/ui/components/card";
import { cn } from "@repo/ui/lib/utils";
import { ExternalLinkIcon } from "lucide-react";
import Link from "next/link";
import { clampQuote, findingLink, needsLiveCheck, originLabel, placeLabel, proofState, fixControl, type AuditFindingRow, type ExpertAction, type FixAction, type RecheckAction, type Severity, type StatusAction } from "@/lib/audit/view-model";
import { formatUtc } from "@/lib/code-index/view-data";
import { RelativeTime } from "@/components/code-index/relative-time";
import { AskExpertButton } from "./ask-expert-button";
import { FindingStatusButton } from "./finding-status-button";
import { FixButton } from "./fix-button";
import { ProofBadge } from "./proof-badge";
import { RecheckButton } from "./recheck-button";

// Full class names written out so Tailwind can see them. Severity is shown by the strip AND the word in the badge, never by color alone.
const STRIP: Record<Severity, string> = { critical: "before:bg-critical", high: "before:bg-high", medium: "before:bg-medium", low: "before:bg-low" };

// One finding: what is wrong in plain words, how sure we are (the live proof), where, the exact code, how to fix it, and the buttons.
// `recheck` is null for members and when live checks are off.
// The quote is saved text from the founder's repository: it is only ever printed as text (React escapes it), never as HTML.
export function FindingCard({ finding, slug, repoFullName, commitSha, setStatus, askExpert, recheck, makeFix, appId, canManage }: { appId: string; canManage: boolean; makeFix: FixAction; finding: AuditFindingRow; slug: string; repoFullName: string; commitSha: string | null; setStatus: StatusAction; askExpert: ExpertAction; recheck: RecheckAction | null }) {
  const dismissed = finding.status === "dismissed";
  const place = placeLabel(finding);
  const href = findingLink(repoFullName, commitSha, finding);
  const quote = finding.quote ? clampQuote(finding.quote) : null;
  const fix = fixControl({ canManage, status: finding.status, ruleId: finding.ruleId, fix: finding.fix });

  return (
    <Card className={cn("relative h-full overflow-hidden before:absolute before:inset-y-0 before:left-0 before:w-1 before:content-['']", STRIP[finding.severity], dismissed && "opacity-90")}>
      <CardHeader>
        <h4 className="text-base font-semibold [overflow-wrap:anywhere]">{finding.title}</h4>
        <CardAction>
          <Badge variant={finding.severity} className="capitalize">
            {finding.severity}
          </Badge>
        </CardAction>
      </CardHeader>
      <CardContent className="flex min-w-0 flex-col gap-3">
        <p className="text-muted-foreground [overflow-wrap:anywhere]">{finding.summary}</p>
        <div className="flex flex-wrap items-center gap-2">
          <ProofBadge state={proofState(finding.status, finding.liveChecks, finding.detector)} />
          <Badge variant="outline">{originLabel(finding.detector, finding.confidence)}</Badge>
          {needsLiveCheck(finding) ? <Badge variant="secondary">Needs a live check</Badge> : null}
          {place ? (
            href ? (
              <a href={href} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-1 font-mono text-xs underline underline-offset-4 [overflow-wrap:anywhere]">
                {place}
                <ExternalLinkIcon aria-hidden className="size-3 shrink-0" />
                <span className="sr-only"> (opens on GitHub, in a new tab)</span>
              </a>
            ) : (
              <span className="min-w-0 font-mono text-xs text-muted-foreground [overflow-wrap:anywhere]">{place}</span>
            )
          ) : null}
        </div>
        {finding.liveChecks.length > 0 ? (
          <details className="text-sm">
            <summary className="w-fit cursor-pointer rounded-sm font-medium underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">How we proved it</summary>
            <ul className="mt-2 flex flex-col gap-1 text-muted-foreground">
              {finding.liveChecks.map((check) => (
                <li key={check.checkId} className="[overflow-wrap:anywhere]">
                  {check.summary} <span className="whitespace-nowrap">· <RelativeTime iso={check.checkedAt} fallback={formatUtc(check.checkedAt)} /></span>
                </li>
              ))}
            </ul>
          </details>
        ) : null}
        {quote ? (
          <pre role="group" aria-label="The code that shows the problem" tabIndex={0} className="max-w-full overflow-x-auto rounded-md border bg-muted/50 p-3 font-mono text-xs leading-5">
            <code>{quote.truncated ? `${quote.text}\n…` : quote.text}</code>
          </pre>
        ) : null}
        {finding.fixHint ? (
          <details className="text-sm">
            <summary className="w-fit cursor-pointer rounded-sm font-medium underline-offset-4 hover:underline focus-visible:ring-3 focus-visible:ring-ring/50 focus-visible:outline-none">How to fix</summary>
            <p className="mt-2 text-muted-foreground [overflow-wrap:anywhere]">{finding.fixHint}</p>
          </details>
        ) : null}
        {fix.link ? (
          <p className="text-sm">
            Fix: {fix.link.label} ·{" "}
            <Link href={`/o/${slug}/apps/${appId}/fixes/${fix.link.fixId}`} className="underline underline-offset-4">
              View fix<span className="sr-only"> for: {finding.title}</span>
            </Link>
          </p>
        ) : null}
        {fix.failure ? <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">{fix.failure}</p> : null}
      </CardContent>
      <CardFooter className="mt-auto flex-wrap items-start gap-2">
        {fix.button && fix.button !== "expert" ? <FixButton plan={fix.button} slug={slug} appId={appId} findingId={finding.id} title={finding.title} action={makeFix} /> : null}
        {recheck && finding.canRecheck ? <RecheckButton slug={slug} findingId={finding.id} title={finding.title} action={recheck} /> : null}
        <AskExpertButton slug={slug} findingId={finding.id} title={finding.title} action={askExpert} primary={fix.button === "expert"} />
        <FindingStatusButton slug={slug} findingId={finding.id} title={finding.title} target={dismissed ? "open" : "dismissed"} action={setStatus} />
      </CardFooter>
    </Card>
  );
}
