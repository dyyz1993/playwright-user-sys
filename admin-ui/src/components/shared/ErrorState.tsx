import { CircleAlert, RotateCw } from 'lucide-react';
import { Button } from '@/components/ui/button';

export type ErrorStateProps = {
  title?: string;
  message?: string;
  onRetry?: () => void;
  compact?: boolean;
  testId?: string;
};

export function ErrorState({ title = '加载失败', message, onRetry, compact = false, testId }: ErrorStateProps) {
  if (compact) {
    return (
      <div
        data-testid={testId}
        role="alert"
        className="flex items-center justify-between gap-3 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm"
      >
        <div className="flex min-w-0 items-center gap-2 text-destructive-text">
          <CircleAlert aria-hidden className="h-4 w-4 shrink-0" />
          <span className="truncate">{message ?? title}</span>
        </div>
        {onRetry ? (
          <Button type="button" variant="outline" size="sm" onClick={onRetry} data-testid="error-retry">
            <RotateCw aria-hidden className="h-3.5 w-3.5" />
            重试
          </Button>
        ) : null}
      </div>
    );
  }

  return (
    <div
      data-testid={testId}
      role="alert"
      className="flex flex-col items-center justify-center rounded-lg border bg-card px-6 py-12 text-center"
    >
      <CircleAlert aria-hidden className="mb-3 h-10 w-10 text-destructive" />
      <p className="text-base font-medium text-foreground">{title}</p>
      {message ? <p className="mt-1 max-w-md text-sm text-muted-foreground">{message}</p> : null}
      {onRetry ? (
        <Button type="button" variant="outline" className="mt-4" onClick={onRetry} data-testid="error-retry">
          <RotateCw aria-hidden className="h-4 w-4" />
          重试
        </Button>
      ) : null}
    </div>
  );
}
