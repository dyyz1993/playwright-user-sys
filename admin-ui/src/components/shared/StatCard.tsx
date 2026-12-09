import type { ReactNode } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { Skeleton } from '@/components/ui/skeleton';

export type StatCardProps = {
  label: string;
  value: ReactNode;
  hint?: ReactNode;
  loading?: boolean;
  testId?: string;
};

export function StatCard({ label, value, hint, loading, testId }: StatCardProps) {
  return (
    // h-full：同一行里并排的卡片（有的带说明行、有的不带）被撑到一样高
    <Card className="h-full min-w-0 py-4" data-testid={testId}>
      <CardContent className="space-y-1.5 px-4">
        <p className="text-xs font-medium text-muted-foreground">{label}</p>
        {loading ? (
          <Skeleton className="h-7 w-24" aria-label="加载中" />
        ) : (
          <div className="text-2xl font-semibold tabular-nums tracking-tight text-foreground">{value}</div>
        )}
        {hint ? <p className="truncate text-xs text-muted-foreground">{hint}</p> : null}
      </CardContent>
    </Card>
  );
}
