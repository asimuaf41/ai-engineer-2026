import { Skeleton } from "@repo/ui/components/skeleton";

export default function Loading() {
  return (
    <div role="status" aria-busy="true" className="mx-auto flex w-full max-w-3xl flex-col gap-8">
      <span className="sr-only">Loading your team…</span>
      <Skeleton aria-hidden className="h-10 w-32" />
      <Skeleton aria-hidden className="h-40 rounded-2xl" />
      <Skeleton aria-hidden className="h-32 rounded-xl" />
    </div>
  );
}
