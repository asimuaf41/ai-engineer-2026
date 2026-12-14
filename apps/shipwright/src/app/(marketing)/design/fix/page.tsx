import type { Metadata } from "next";
import Link from "next/link";
import { FixReview } from "@/components/fix/fix-review";
import { FixSkeleton } from "@/components/fix/fix-skeleton";
import { FIX_FIXTURES, FIX_FIXTURE_NAMES, isFixFixtureName } from "@/lib/fix/fixtures";
import { demoAskExpert, demoDiscard, demoNeedsPermission, demoOpenPr, demoRefresh, demoRetry, demoRetryStart, demoStartFailed } from "./actions";

// Internal: a preview of the fix review page with fake data, so every state can be seen and scanned for accessibility without a
// database. The real page is under /o/<workspace>/apps/<app>/fixes/<fix>.
export const metadata: Metadata = { title: "Fix page preview", robots: { index: false, follow: false } };

export default async function Page({ searchParams }: { searchParams: Promise<{ state?: string | string[] }> }) {
  const { state } = await searchParams;
  const name = typeof state === "string" ? state : undefined;
  const loading = name === "loading";
  const fixture = isFixFixtureName(name) ? name : "review";

  return (
    <div className="container-page flex flex-col gap-8 py-10">
      <nav aria-label="Preview states" className="flex flex-col gap-3 rounded-xl border bg-muted/30 p-4">
        <p className="text-sm font-medium">Design preview: fake data, nothing here is real.</p>
        <ul className="flex flex-wrap gap-2">
          {[...FIX_FIXTURE_NAMES, "loading"].map((item) => (
            <li key={item}>
              <Link href={`/design/fix?state=${item}`} aria-current={item === (loading ? "loading" : fixture) ? "page" : undefined} className="rounded-md border px-2.5 py-1.5 text-sm hover:bg-accent aria-[current=page]:border-brand aria-[current=page]:bg-brand/10">
                {item}
              </Link>
            </li>
          ))}
        </ul>
      </nav>

      {/* The key makes each state a fresh page, so ticked boxes don't carry over. */}
      {loading ? <FixSkeleton /> : <FixReview key={fixture} data={FIX_FIXTURES[fixture]} discard={demoDiscard} makeFix={demoRetry} askExpert={demoAskExpert} approve={fixture === "start-failed" ? demoStartFailed : demoOpenPr} retryStart={demoRetryStart} preview openPr={fixture === "needs-permission" ? demoNeedsPermission : demoOpenPr} refresh={demoRefresh} />}
    </div>
  );
}
