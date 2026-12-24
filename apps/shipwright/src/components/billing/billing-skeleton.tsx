import { Skeleton } from "@repo/ui/components/skeleton";

// A grey outline of the billing page, in the same order: heading, plan card, options, expert box. (loading.tsx and the preview use it.)
export function BillingSkeleton() {
  return (
    <div role="status" aria-busy="true" className="mx-auto flex w-full max-w-3xl flex-col gap-6">
      <span className="sr-only">Loading your billing…</span>
      <div aria-hidden className="flex flex-col gap-3">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-10 w-2/3 max-w-md" />
      </div>
      <div aria-hidden className="flex flex-col gap-4 rounded-xl border bg-card p-4 sm:p-6">
        <Skeleton className="h-6 w-56" />
        <Skeleton className="h-4 w-full max-w-sm" />
        <Skeleton className="h-4 w-48" />
      </div>
      <div aria-hidden className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Skeleton className="h-48 rounded-xl" />
        <Skeleton className="h-48 rounded-xl" />
      </div>
      <Skeleton aria-hidden className="h-56 rounded-xl" />
    </div>
  );
}
