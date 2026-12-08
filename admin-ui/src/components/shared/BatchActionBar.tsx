import { X } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';

export type BatchActionBarProps = {
  selectedCount: number;
  onClear: () => void;
  children: ReactNode;
  testId?: string;
};

export function BatchActionBar({ selectedCount, onClear, children, testId = 'batch-action-bar' }: BatchActionBarProps) {
  if (selectedCount <= 0) return null;
  return (
    <div
      data-testid={testId}
      className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-primary/30 bg-primary/5 px-3 py-2"
    >
      <div className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-foreground">已选 {selectedCount} 项</span>
        <div className="flex flex-wrap items-center gap-2">{children}</div>
      </div>
      <Button type="button" variant="ghost" size="sm" onClick={onClear}>
        <X aria-hidden className="h-3.5 w-3.5" />
        取消选择
      </Button>
    </div>
  );
}
