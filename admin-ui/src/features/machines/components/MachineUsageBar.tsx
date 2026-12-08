import type { ReactNode } from 'react';
import { Progress } from '@/components/ui/progress';
import { formatPercent } from '@/lib/format';
import { cn } from '@/lib/utils';

export type MachineUsageBarProps = {
  value: number | null | undefined;
  labelText?: string;
  compact?: boolean;
  showBar?: boolean;
  tone?: 'default' | 'warning' | 'error';
  trailing?: ReactNode;
  children?: ReactNode;
};

const INDICATOR_TONE_CLASS: Record<'default' | 'warning' | 'error', string> = {
  default: '[&_[data-slot=progress-indicator]]:bg-primary',
  warning: '[&_[data-slot=progress-indicator]]:bg-warning',
  error: '[&_[data-slot=progress-indicator]]:bg-destructive',
};

export function MachineUsageBar({
  value,
  labelText,
  compact = false,
  showBar = true,
  tone = 'default',
  trailing,
  children,
}: MachineUsageBarProps) {
  const hasValue = typeof value === 'number' && Number.isFinite(value);
  const clamped = hasValue ? Math.min(100, Math.max(0, Math.round(value))) : 0;
  const text = labelText ?? (hasValue ? formatPercent(clamped) : '—');

  if (!hasValue && !labelText) {
    return <span className="text-sm text-muted-foreground tabular-nums">—</span>;
  }

  if (compact) {
    return (
      <div className="min-w-20 space-y-1">
        <div className="flex items-center gap-1.5">
          <span className="text-sm text-foreground tabular-nums whitespace-nowrap">{text}</span>
          {children}
        </div>
        {showBar && hasValue ? (
          <Progress value={clamped} aria-label={text} className={cn('h-1.5 bg-muted', INDICATOR_TONE_CLASS[tone])} />
        ) : null}
      </div>
    );
  }

  return (
    <div className="flex min-w-0 flex-1 items-center gap-2.5">
      <div className="flex shrink-0 items-center gap-1.5">
        <span className="min-w-10 text-sm text-foreground tabular-nums whitespace-nowrap">{text}</span>
        {children}
      </div>
      {showBar && hasValue ? (
        <Progress
          value={clamped}
          aria-label={text}
          className={cn('h-1.5 flex-1 bg-muted', INDICATOR_TONE_CLASS[tone])}
        />
      ) : null}
      {trailing ? <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{trailing}</span> : null}
    </div>
  );
}
