import type { Metadata } from "next";
import Link from "next/link";
import { ReportSkeleton } from "@/components/report/report-skeleton";
import { ReportView } from "@/components/report/report-view";
import { isReportFixtureName, REPORT_FIXTURE_NAMES, REPORT_FIXTURES } from "@/lib/report/fixtures";
import { demoMakeFix, demoRun, demoStop } from "./actions";

// Internal: a preview of the app home page with fake data, so the design can be checked without a database (and so every state
// can be scanned for accessibility in CI). The real page is under /o/<workspace>/apps/<app>.
export const metadata: Metadata = { title: "App overview preview", robots: { index: false, follow: false } };

type Params = { state?: string | string[] };

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const { state } = await searchParams;
  const name = typeof state === "string" ? state : undefined;
  const loading = name === "loading";
  const fixture = isReportFixtureName(name) ? name : "problems";

  const linkClass = "rounded-md border px-2.5 py-1.5 text-sm hover:bg-accent";
  const links = [...REPORT_FIXTURE_NAMES.map((item) => ({ label: item, href: `/design/report?state=${item}`, current: !loading && item === fixture })), { label: "filter-empty", href: "/design/report?state=problems&area=rls", current: false }, { label: "loading", href: "/design/report?state=loading", current: loading }];
  return (
    <div className="flex flex-col gap-4 py-6">
      <nav aria-label="Preview states" className="container-page flex flex-col gap-3 rounded-xl border bg-muted/30 p-4">
        <p className="text-sm font-medium">Design preview: fake data, nothing here is real.</p>
        <ul className="flex flex-wrap gap-2">
          {links.map((item) => (
            <li key={item.label}>
              <Link href={item.href} aria-current={item.current ? "page" : undefined} className={`${linkClass} aria-[current=page]:border-brand aria-[current=page]:bg-brand/10`}>
                {item.label}
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      {loading ? (
        <ReportSkeleton />
      ) : (
        <ReportView data={REPORT_FIXTURES[fixture]} slug="acme-labs-x7k2" appId={REPORT_FIXTURES[fixture].report.app.id} start={demoRun} stop={demoStop} makeFix={demoMakeFix} preview />
      )}
    </div>
  );
}
