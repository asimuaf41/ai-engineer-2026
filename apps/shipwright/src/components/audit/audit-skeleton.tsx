import { Skeleton } from "@repo/ui/components/skeleton";

// A grey outline of the Audit page: header, the four checks, the score, three findings. (loading.tsx and the design preview use it.)
export function AuditSkeleton() {
  return (
    <div role="status" aria-busy="true" className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <span className="sr-only">Loading your audit…</span>
      <div aria-hidden className="flex flex-col gap-3">
        <Skeleton className="h-4 w-16" />
        <Skeleton className="h-10 w-3/4 max-w-md" />
        <Skeleton className="h-4 w-56" />
      </div>
      <Skeleton aria-hidden className="h-24 w-full rounded-2xl" />
      <div aria-hidden className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        {[0, 1, 2, 3].map((card) => (
          <Skeleton key={card} className="h-20 w-full rounded-xl" />
        ))}
      </div>
      <div aria-hidden className="flex flex-col gap-3">
        {[0, 1, 2].map((card) => (
          <Skeleton key={card} className="h-36 w-full rounded-xl" />
        ))}
      </div>
    </div>
  );
}
