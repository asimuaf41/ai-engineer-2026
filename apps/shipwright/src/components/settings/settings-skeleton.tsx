import { Skeleton } from "@repo/ui/components/skeleton";

// A grey outline of the settings page. (loading.tsx and the design preview use it.)
export function SettingsSkeleton() {
  return (
    <div role="status" aria-busy="true" className="mx-auto flex w-full max-w-2xl flex-col gap-6">
      <span className="sr-only">Loading your settings…</span>
      <div aria-hidden className="flex flex-col gap-3">
        <Skeleton className="h-4 w-20" />
        <Skeleton className="h-10 w-3/4 max-w-md" />
      </div>
      <div aria-hidden className="flex flex-col gap-4 rounded-2xl border bg-card p-4 sm:p-6">
        <Skeleton className="h-6 w-32" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-11 w-full" />
        <Skeleton className="h-6 w-48" />
        <Skeleton className="h-11 w-28" />
      </div>
    </div>
  );
}
