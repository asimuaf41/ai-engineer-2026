import { Alert, AlertDescription, AlertTitle } from "@repo/ui/components/alert";
import { Badge } from "@repo/ui/components/badge";
import { Card, CardAction, CardContent, CardHeader, CardTitle } from "@repo/ui/components/card";
import { CheckIcon, LockIcon } from "lucide-react";
import type { ReactNode } from "react";
import { DatedText } from "@/components/billing/local-date";
import type { BillingView } from "@/lib/billing/view-model";

// The plan of one app, in words: what it is, until when, what is unlocked and what is not. Draws only; every decision is in billingView.
// `manage` is the "Manage billing" button (only passed to owners and admins who have something to manage).
export function PlanCard({ view, appName, manage }: { view: BillingView; appName: string; manage?: ReactNode }) {
  return (
    <section aria-labelledby="plan-title" className="flex flex-col gap-3">
      {view.banner ? (
        <Alert variant={view.banner.tone === "warning" ? "warning" : "default"}>
          <AlertTitle>{view.banner.tone === "warning" ? "Your payment failed" : "Guardian is ending"}</AlertTitle>
          <AlertDescription>
            <DatedText line={view.banner.line} />
          </AlertDescription>
        </Alert>
      ) : null}
      <Card>
        <CardHeader>
          <CardTitle>
            <h2 id="plan-title" className="flex flex-wrap items-center gap-2 text-lg">
              {view.title}
              <Badge variant="secondary" className="font-normal">
                <DatedText line={view.status} />
              </Badge>
            </h2>
          </CardTitle>
          <CardAction>{manage}</CardAction>
          <p className="text-sm text-muted-foreground">
            <span className="sr-only">App: </span>
            {appName}
          </p>
        </CardHeader>
        <CardContent className="flex flex-col gap-4">
          <ul className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:gap-x-6">
            {view.features.map((feature) => (
              <li key={feature.label} className="flex items-center gap-2 text-sm">
                {feature.on ? <CheckIcon aria-hidden className="size-4 text-brand" /> : <LockIcon aria-hidden className="size-4 text-muted-foreground" />}
                <span className="sr-only">{feature.on ? "Included: " : "Locked: "}</span>
                <span className={feature.on ? undefined : "text-muted-foreground"}>{feature.label}</span>
                {feature.note ? <span className="text-xs text-muted-foreground">({feature.note})</span> : null}
              </li>
            ))}
          </ul>
          <p className="text-sm text-muted-foreground">
            <DatedText line={view.nextAudit} />
          </p>
          {view.memberNote ? <p className="rounded-md bg-muted p-3 text-sm">{view.memberNote}</p> : null}
        </CardContent>
      </Card>
    </section>
  );
}
