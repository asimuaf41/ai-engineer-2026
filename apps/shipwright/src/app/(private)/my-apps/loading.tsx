import { Skeleton } from "@repo/ui/components/skeleton";
import { PrivateHeader } from "@/components/org/private-header";

export default function Loading() {
  return (
    <>
      <PrivateHeader />
      <main id="main" className="container-page flex justify-center py-12 sm:py-20">
        <div role="status" className="flex w-full max-w-md flex-col gap-4">
          <span className="sr-only">Loading your apps…</span>
          <Skeleton className="h-8 w-48" />
          <Skeleton className="h-16 w-full" />
          <Skeleton className="h-16 w-full" />
        </div>
      </main>
    </>
  );
}
