import Link from "next/link";
import { ExpertPanel, type RequestExpertAction } from "@/components/billing/expert-panel";
import { ManageButton } from "@/components/billing/manage-button";
import { type CheckoutAction, FixPackOffer, GuardianOffer } from "@/components/billing/offer-cards";
import { type ConfirmAction, PaymentStatus } from "@/components/billing/payment-status";
import { PlanCard } from "@/components/billing/plan-card";
import type { PortalResult } from "@/lib/billing/portal";
import type { PollPhase } from "@/lib/billing/poll";
import { type BillingView, type ExpertRow } from "@/lib/billing/view-model";

export type BillingActions = {
  checkout: CheckoutAction;
  confirm: ConfirmAction;
  portal: () => Promise<PortalResult>;
  request: RequestExpertAction;
};

// The whole billing page of one app, drawn from data and actions it is given. The real page and the design preview both use it, so
// what the preview shows is what the founder sees. Server component: only the small pieces inside need the browser.
export function BillingScreen({
  slug,
  appId,
  appName,
  view,
  rows,
  loadFailed = false,
  sessionId = null,
  canRequestExpert,
  actions,
  startPhase,
}: {
  slug: string;
  appId: string;
  appName: string;
  view: BillingView;
  rows: ExpertRow[];
  loadFailed?: boolean;
  // A checkout session id from ?checkout=: shows "Confirming your payment…".
  sessionId?: string | null;
  canRequestExpert: boolean;
  actions: BillingActions;
  startPhase?: PollPhase;
}) {
  const anyOffer = view.options.fixPack || view.options.guardian;
  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <header className="flex flex-col gap-1">
        <p className="text-sm text-muted-foreground">
          <Link href={`/o/${slug}/apps/${appId}`} className="underline underline-offset-4">
            App overview
          </Link>
        </p>
        <h1 className="text-3xl font-semibold tracking-tight [overflow-wrap:anywhere]">Billing · {appName}</h1>
      </header>

      {sessionId ? <PaymentStatus slug={slug} appId={appId} sessionId={sessionId} confirm={actions.confirm} {...(startPhase ? { startPhase } : {})} /> : null}

      <PlanCard view={view} appName={appName} manage={view.canManage ? <ManageButton action={actions.portal} /> : undefined} />

      {anyOffer ? (
        <section aria-labelledby="options-title" className="flex flex-col gap-3">
          <h2 id="options-title" className="text-lg font-semibold">
            Unlock more for this app
          </h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
            {view.options.fixPack ? (
              <div id="fix-pack" className="scroll-mt-24">
                <FixPackOffer appId={appId} checkout={actions.checkout} headingLevel="h3" />
              </div>
            ) : null}
            {view.options.guardian ? (
              <div id="guardian" className="scroll-mt-24">
                <GuardianOffer appId={appId} checkout={actions.checkout} headingLevel="h3" />
              </div>
            ) : null}
          </div>
        </section>
      ) : null}

      <ExpertPanel slug={slug} appId={appId} rows={rows} canAct={canRequestExpert} loadFailed={loadFailed} request={actions.request} checkout={actions.checkout} />
    </div>
  );
}
