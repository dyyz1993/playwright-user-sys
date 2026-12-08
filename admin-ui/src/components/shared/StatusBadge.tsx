import type { ReactNode } from 'react';
import type { StatusTone } from '@/lib/status-labels';
import { cn } from '@/lib/utils';

const TONE_CLASS: Record<StatusTone, string> = {
  success: 'bg-success/15 text-success-text border-success/25',
  warning: 'bg-warning/15 text-warning-text border-warning/25',
  error: 'bg-destructive/15 text-destructive-text border-destructive/25',
  info: 'bg-info/15 text-info-text border-info/25',
  neutral: 'bg-muted text-neutral-text border-border',
};

export type StatusBadgeProps = {
  tone: StatusTone;
  children: ReactNode;
  testId?: string;
};

export function StatusBadge({ tone, children, testId }: StatusBadgeProps) {
  return (
    <span
      data-testid={testId}
      className={cn(
        'inline-flex items-center rounded-md border px-2 py-0.5 text-xs font-medium whitespace-nowrap',
        TONE_CLASS[tone]
      )}
    >
      {children}
    </span>
  );
}
