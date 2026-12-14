import type { Metadata } from "next";
import Link from "next/link";
import { AuditSkeleton } from "@/components/audit/audit-skeleton";
import { AuditView } from "@/components/audit/audit-view";
import { AUDIT_FIXTURES, AUDIT_FIXTURE_NAMES, isAuditFixtureName } from "@/lib/audit/fixtures";
import { demoAskExpert, demoMakeFix, demoRecheck, demoRun, demoSetStatus, demoStop } from "./actions";

// Internal: a preview of the Audit page with fake data, so the design can be checked without a database (and so every state
// can be scanned for accessibility in CI). The real page is under /o/<workspace>/apps/<app>/audit.
export const metadata: Metadata = { title: "Audit page preview", robots: { index: false, follow: false } };

type Params = { state?: string | string[]; error?: string | string[] };

export default async function Page({ searchParams }: { searchParams: Promise<Params> }) {
  const { state, error } = await searchParams;
  const name = typeof state === "string" ? state : undefined;
  const loading = name === "loading";
  const fixture = isAuditFixtureName(name) ? name : "finished";

  const linkClass = "rounded-md border px-2.5 py-1.5 text-sm hover:bg-accent";
  return (
    <div className="container-page flex flex-col gap-8 py-10">
      <nav aria-label="Preview states" className="flex flex-col gap-3 rounded-xl border bg-muted/30 p-4">
        <p className="text-sm font-medium">Design preview: fake data, nothing here is real.</p>
        <ul className="flex flex-wrap gap-2">
          {[...AUDIT_FIXTURE_NAMES, "loading"].map((item) => (
            <li key={item}>
              <Link href={`/design/audit?state=${item}`} aria-current={item === (loading ? "loading" : fixture) ? "page" : undefined} className={`${linkClass} aria-[current=page]:border-brand aria-[current=page]:bg-brand/10`}>
                {item}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {loading ? <AuditSkeleton /> : <AuditView data={AUDIT_FIXTURES[fixture]} errorValue={error} start={demoRun} stop={demoStop} preview setStatus={demoSetStatus} askExpert={demoAskExpert} recheck={demoRecheck} makeFix={demoMakeFix} />}
    </div>
  );
}
