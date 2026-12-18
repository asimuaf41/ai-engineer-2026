import { Skeleton } from "@repo/ui/components/skeleton";

// A grey outline of the app home page while it loads: header, the score card, the chips and a few cards.
export function ReportSkeleton() {
  return (
    <div role="status" aria-busy="true" className="mx-auto flex w-full max-w-5xl flex-col gap-6 px-4 py-8 sm:px-6">
      <span className="sr-only">Loading your report…</span>
      <div aria-hidden className="flex flex-col gap-3">
        <Skeleton className="h-4 w-24" />
        <Skeleton className="h-10 w-2/3 max-w-md" />
        <Skeleton className="h-4 w-1/2 max-w-sm" />
      </div>
      <div aria-hidden className="grid grid-cols-1 gap-4 rounded-2xl border bg-card p-4 sm:p-6 lg:grid-cols-[1fr_11rem]">
        <div className="flex flex-col gap-5 sm:flex-row sm:items-center">
          <Skeleton className="size-33 rounded-full" />
          <div className="flex flex-1 flex-col gap-3">
            <Skeleton className="h-6 w-40" />
            <Skeleton className="h-4 w-full max-w-sm" />
            <Skeleton className="h-4 w-full max-w-xs" />
          </div>
        </div>
        <div className="grid grid-cols-3 gap-2 lg:grid-cols-1">
          {[0, 1, 2].map((tile) => (
            <Skeleton key={tile} className="h-16 rounded-xl" />
          ))}
        </div>
      </div>
      <div aria-hidden className="flex flex-wrap gap-2">
        {[0, 1, 2, 3, 4].map((chip) => (
          <Skeleton key={chip} className="h-11 w-24 rounded-full" />
        ))}
      </div>
      <div aria-hidden className="grid grid-cols-1 gap-3 md:grid-cols-2 xl:grid-cols-3">
        {[0, 1, 2].map((card) => (
          <Skeleton key={card} className="h-44 rounded-xl" />
        ))}
      </div>
    </div>
  );
}
