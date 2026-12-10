import { ToggleGroup, ToggleGroupItem } from '@/components/ui/toggle-group';
import { CLOUD_RANGE_LABEL, CLOUD_RANGE_VALUES, type CloudRange } from '../constants';

export type CloudRangeTabsProps = {
  value: CloudRange;
  from: string;
  to: string;
  /** patch 里带齐 range / from / to（切走自定义时清掉 from / to） */
  onChange: (patch: { range: CloudRange; from?: string; to?: string }) => void;
};

/** 页头的时间范围分段控件：一点即生效；自定义时出现两个日期输入，改动立即写入 URL */
export function CloudRangeTabs({ value, from, to, onChange }: CloudRangeTabsProps) {
  return (
    <div className="flex flex-wrap items-center gap-2" data-testid="cloud-range-tabs">
      <ToggleGroup
        type="single"
        value={value}
        aria-label="时间范围"
        onValueChange={(next) => {
          if (!next || next === value) return;
          const range = next as CloudRange;
          if (range === 'custom') {
            // 首次切到自定义：从近 7 天窗口起步，避免两个日期都空着
            onChange({ range: 'custom', from: from || to || '', to: to || from || '' });
            return;
          }
          onChange({ range, from: undefined, to: undefined });
        }}
      >
        {CLOUD_RANGE_VALUES.map((range) => (
          <ToggleGroupItem
            key={range}
            value={range}
            aria-label={CLOUD_RANGE_LABEL[range]}
            data-testid={`cloud-range-${range}`}
            className="h-8 px-3 text-sm"
          >
            {CLOUD_RANGE_LABEL[range]}
          </ToggleGroupItem>
        ))}
      </ToggleGroup>
      {value === 'custom' ? (
        <div className="flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
          <input
            type="date"
            value={from}
            max={to || undefined}
            aria-label="开始日期"
            data-testid="cloud-range-from"
            onChange={(event) => {
              const next = event.target.value;
              if (next) onChange({ range: 'custom', from: next, to: to || next });
            }}
            className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground"
          />
          <span aria-hidden>~</span>
          <input
            type="date"
            value={to}
            min={from || undefined}
            aria-label="结束日期"
            data-testid="cloud-range-to"
            onChange={(event) => {
              const next = event.target.value;
              if (next) onChange({ range: 'custom', from: from || next, to: next });
            }}
            className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground"
          />
        </div>
      ) : null}
    </div>
  );
}
