import { Skeleton } from '@/components/ui/skeleton';

/** 表格首次加载时的骨架行；页面在「页码越界、正在把页码拉回去」时也用它占位 */
export function TableSkeleton({ rows, testId }: { rows: number; testId?: string }) {
  return (
    <div className="space-y-3 rounded-lg border bg-card p-4" data-testid={testId} aria-busy="true" aria-label="加载中">
      {Array.from({ length: rows }, (_, index) => (
        <Skeleton key={index} className="h-8 w-full" />
      ))}
    </div>
  );
}
