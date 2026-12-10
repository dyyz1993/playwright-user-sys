import { Button } from '@/components/ui/button';
import { formatNumber } from '@/lib/format';

export type CloudEndReasonChipsProps = {
  reasons: Array<{ endReason: string; sessions: number }>;
  activeReason?: string;
  onReasonClick: (reason: string) => void;
  /** 原因 → 中文含义（没见过的原样返回英文） */
  labelOf: (reason: string) => string;
};

/** ⑤ 结束原因 chip：数量 + 含义（悬停提示英文原因），一点按它筛流水、再点取消 */
export function CloudEndReasonChips({ reasons, activeReason, onReasonClick, labelOf }: CloudEndReasonChipsProps) {
  if (reasons.length === 0) {
    return (
      <div data-testid="cloud-end-reasons" className="text-sm text-muted-foreground">
        区间内还没有已结束的云端会话
      </div>
    );
  }
  return (
    <div data-testid="cloud-end-reasons" className="flex flex-wrap items-center gap-2">
      {reasons.map((item) => {
        const label = labelOf(item.endReason);
        const isKnown = label !== item.endReason;
        const active = activeReason === item.endReason;
        return (
          <Button
            key={item.endReason}
            type="button"
            variant={active ? 'secondary' : 'outline'}
            size="sm"
            className="h-7 px-2.5 text-xs"
            aria-pressed={active}
            data-testid={`cloud-end-reason-${item.endReason}`}
            title={isKnown ? `${item.endReason} · ${label}` : item.endReason}
            onClick={() => onReasonClick(item.endReason)}
          >
            {label}
            <span className="font-mono">×{formatNumber(item.sessions)}</span>
          </Button>
        );
      })}
    </div>
  );
}
