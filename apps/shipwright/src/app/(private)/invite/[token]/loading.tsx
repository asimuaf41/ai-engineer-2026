import { Skeleton } from "@repo/ui/components/skeleton";
import { PrivateHeader } from "@/components/org/private-header";

export default function Loading() {
  return (
    <>
      <PrivateHeader />
      <main id="main" className="container-page flex justify-center py-16 sm:py-24">
        <div role="status" aria-busy="true" className="w-full max-w-md">
          <span className="sr-only">Checking your invite…</span>
          <Skeleton aria-hidden className="h-48 rounded-2xl" />
        </div>
      </main>
    </>
  );
}
