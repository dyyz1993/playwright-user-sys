import { Skeleton } from '@/components/ui/skeleton';

export type PageSkeletonProps = {
  testId?: string;
};

export function PageSkeleton({ testId }: PageSkeletonProps) {
  return (
    <div
      data-testid={testId}
      role="status"
      aria-busy="true"
      aria-label="正在加载"
      className="flex h-dvh w-full overflow-hidden bg-background"
    >
      <div className="hidden w-60 shrink-0 flex-col gap-3 border-r bg-sidebar p-4 xl:flex">
        <Skeleton className="h-8 w-32" />
        <div className="mt-4 space-y-2">
          {Array.from({ length: 6 }, (_, i) => (
            <Skeleton key={i} className="h-8 w-full" />
          ))}
        </div>
      </div>
      <div className="flex min-w-0 flex-1 flex-col">
        <div className="flex h-14 items-center justify-between border-b px-4 md:px-6">
          <Skeleton className="h-5 w-28" />
          <Skeleton className="h-8 w-36" />
        </div>
        <div className="flex-1 space-y-4 p-4 md:p-6">
          <div className="grid grid-cols-2 gap-4 lg:grid-cols-4">
            {Array.from({ length: 4 }, (_, i) => (
              <Skeleton key={i} className="h-24 w-full" />
            ))}
          </div>
          <Skeleton className="h-64 w-full" />
        </div>
      </div>
    </div>
  );
}
