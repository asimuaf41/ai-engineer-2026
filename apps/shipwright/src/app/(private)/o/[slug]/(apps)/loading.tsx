import { Skeleton } from "@repo/ui/components/skeleton";

// Shown while the list of apps is read.
export default function Loading() {
  return (
    <div role="status" className="mx-auto flex w-full max-w-4xl flex-col gap-6">
      <span className="sr-only">Loading your apps</span>
      <Skeleton className="h-10 w-32" />
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <Skeleton className="h-32 rounded-xl" />
        <Skeleton className="h-32 rounded-xl" />
      </div>
    </div>
  );
}
