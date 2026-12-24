import { Skeleton } from "@repo/ui/components/skeleton";

// While the link is checked: the shape of the card, no spinner.
export default function Loading() {
  return (
    <div className="mx-auto flex w-full max-w-md flex-col gap-4 px-4 py-16" aria-busy="true" aria-label="Loading">
      <Skeleton className="h-6 w-2/3" />
      <Skeleton className="h-4 w-full" />
      <Skeleton className="h-11 w-44" />
    </div>
  );
}
