import { Card, CardContent, CardFooter, CardHeader } from "@repo/ui/components/card";
import { Skeleton } from "@repo/ui/components/skeleton";

// The grey outline of one FindingCard, in the same order: title and severity, what is wrong, badges and file, the code, the buttons.
function FindingCardSkeleton() {
  return (
    <Card className="relative overflow-hidden before:absolute before:inset-y-0 before:left-0 before:w-1 before:bg-muted before:content-['']">
      <CardHeader className="flex items-start justify-between gap-3">
        <Skeleton className="h-5 w-2/3" />
        <Skeleton className="h-5 w-16 shrink-0 rounded-full" />
      </CardHeader>
      <CardContent className="flex flex-col gap-3">
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-full" />
          <Skeleton className="h-4 w-4/5" />
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <Skeleton className="h-5 w-24 rounded-full" />
          <Skeleton className="h-5 w-28 rounded-full" />
          <Skeleton className="h-4 w-40" />
        </div>
        <Skeleton className="h-20 w-full" />
        <Skeleton className="h-4 w-24" />
      </CardContent>
      <CardFooter className="flex-wrap gap-2">
        <Skeleton className="h-7 w-32" />
        <Skeleton className="h-7 w-28" />
        <Skeleton className="h-7 w-20" />
      </CardFooter>
    </Card>
  );
}

// A grey outline of the Audit page: header, the score, the checks, then the findings heading and three finding cards. (loading.tsx and the design preview use it.)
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
      <div aria-hidden className="flex flex-col gap-3">
        <Skeleton className="h-6 w-28" />
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          {[0, 1, 2, 3, 4].map((card) => (
            <Skeleton key={card} className="h-20 w-full rounded-xl" />
          ))}
        </div>
      </div>
      <div aria-hidden className="flex flex-col gap-4">
        <Skeleton className="h-6 w-32" />
        <div className="flex flex-col gap-3">
          <Skeleton className="h-5 w-24" />
          {[0, 1, 2].map((card) => (
            <FindingCardSkeleton key={card} />
          ))}
        </div>
      </div>
    </div>
  );
}
