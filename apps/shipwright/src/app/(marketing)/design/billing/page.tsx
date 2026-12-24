import type { Metadata } from "next";
import Link from "next/link";
import { BillingScreen } from "@/components/billing/billing-screen";
import { BillingSkeleton } from "@/components/billing/billing-skeleton";
import { PaywallPreview } from "@/components/billing/paywall-preview";
import { IssueCard } from "@/components/report/issue-card";
import { BILLING_FIXTURE_NAMES, BILLING_FIXTURES, isBillingFixtureName, PREVIEW_APP, PREVIEW_EXPERT_ROWS } from "@/lib/billing/fixtures";
import { billingView } from "@/lib/billing/view-model";
import { REPORT_FIXTURES } from "@/lib/report/fixtures";
import { ctaFor } from "@/lib/report/home-core";
import { demoCheckout, demoConfirm, demoNeedsPlan, demoPortal, demoRequestExpert } from "./actions";

// Internal: a preview of the billing page with fake data, so the design can be checked without Stripe or a database (and so every state
// can be scanned for accessibility in CI). The real page is under /o/<workspace>/apps/<app>/billing.
export const metadata: Metadata = { title: "Billing preview", robots: { index: false, follow: false } };

type Params = { state?: string | string[]; paywall?: string | string[] };

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const query = await searchParams;
  const state = typeof query.state === "string" ? query.state : undefined;
  const paywallOpen = query.paywall === "open";
  const name = isBillingFixtureName(state) ? state : "free";
  const loading = name === "loading";
  const fixture = loading ? null : BILLING_FIXTURES[name];

  // An open problem with a "Fix it" button, to show the real path: press it -> needs_plan -> the paywall.
  const item = REPORT_FIXTURES.problems.report.open.find((open) => ctaFor(open, true).kind === "fix");

  const linkClass = "rounded-md border px-2.5 py-1.5 text-sm hover:bg-accent";
  const links = [
    ...BILLING_FIXTURE_NAMES.map((value) => ({ label: value, href: `/design/billing?state=${value}`, current: value === name && !paywallOpen })),
    { label: "paywall-open", href: "/design/billing?state=free&paywall=open", current: paywallOpen },
  ];

  return (
    <div className="flex flex-col gap-4 py-6">
      <nav aria-label="Preview states" className="container-page flex flex-col gap-3 rounded-xl border bg-muted/30 p-4">
        <p className="text-sm font-medium">Design preview: fake data, nothing here is real.</p>
        <ul className="flex flex-wrap gap-2">
          {links.map((link) => (
            <li key={link.label}>
              <Link href={link.href} aria-current={link.current ? "page" : undefined} className={`${linkClass} aria-[current=page]:border-brand aria-[current=page]:bg-brand/10`}>
                {link.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      <div className="container-page flex flex-col gap-6">
        {loading || !fixture ? (
          <BillingSkeleton />
        ) : (
          <BillingScreen
            slug={PREVIEW_APP.slug}
            appId={PREVIEW_APP.appId}
            appName={PREVIEW_APP.name}
            view={billingView(fixture.billing, fixture.isAdmin)}
            rows={fixture.expert ?? (fixture.isAdmin ? PREVIEW_EXPERT_ROWS : PREVIEW_EXPERT_ROWS.slice(0, 2))}
            sessionId={fixture.sessionId}
            canRequestExpert={fixture.isAdmin}
            actions={{ checkout: demoCheckout, confirm: demoConfirm, portal: demoPortal, request: demoRequestExpert }}
            {...(name === "still-confirming" ? { startPhase: "still_confirming" as const } : {})}
          />
        )}

        <section aria-labelledby="paywall-demo" className="flex max-w-3xl flex-col gap-3 rounded-xl border border-dashed p-4">
          <h2 id="paywall-demo" className="text-sm font-medium">
            Paywall demo
          </h2>
          <PaywallPreview appId={PREVIEW_APP.appId} startOpen={paywallOpen} checkout={demoCheckout} />
          {item ? (
            <div className="max-w-md">
              <IssueCard item={item} slug={PREVIEW_APP.slug} appId={PREVIEW_APP.appId} canFix makeFix={demoNeedsPlan} checkout={demoCheckout} />
            </div>
          ) : null}
        </section>
      </div>
    </div>
  );
}
