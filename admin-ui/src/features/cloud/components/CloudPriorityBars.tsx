import { formatNumber } from '@/lib/format';
import type { PrioritySegment } from '../types';
import { formatCloudDuration } from '../utils';

export type CloudPriorityBarsProps = {
  title: string;
  segments: PrioritySegment[];
  /** 段的配色类（bg-success / bg-info / bg-warning），和 key 一一对应 */
  segmentColor: Record<string, string>;
  /** 点击段把流水按它筛（undefined = 整条不可点） */
  activeValue?: string;
  onSegmentClick?: (value: string) => void;
  testId: string;
};

/** 横条上一段（含图例）；可点的段是按钮，一点生效、再点取消 */
function SegmentPiece({
  segment,
  colorClass,
  active,
  onClick,
  testId,
}: {
  segment: PrioritySegment;
  colorClass: string;
  active: boolean;
  onClick?: (value: string) => void;
  testId: string;
}) {
  const clickable = Boolean(onClick && segment.filterValue);
  const legend = (
    <span className="inline-flex min-w-0 items-center gap-1.5 text-xs">
      <span aria-hidden className={`inline-block h-2.5 w-2.5 shrink-0 rounded-sm ${colorClass}`} />
      <span className="text-foreground">
        {segment.label} {formatNumber(segment.sessions)} 个
      </span>
      <span className="text-muted-foreground">· {formatCloudDuration(segment.seconds)}</span>
      {active ? <span className="text-info-text">（筛选中，再点取消）</span> : null}
    </span>
  );
  if (!clickable) {
    return <span data-testid={`${testId}-segment-${segment.key}`}>{legend}</span>;
  }
  return (
    <button
      type="button"
      data-testid={`${testId}-segment-${segment.key}`}
      aria-pressed={active}
      aria-label={`只看${segment.label}：${segment.sessions} 个会话`}
      onClick={() => onClick?.(segment.filterValue ?? '')}
      className="min-w-0 rounded text-left hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      {legend}
    </button>
  );
}

/**
 * ② 优先级条：一行带占比的横条 + 图例。某一档是 0 也显示出来（占比 0、条上不画宽度），
 * 让「主力档没有云端会话」一眼可见而不是漏画。
 */
export function CloudPriorityBars({
  title,
  segments,
  segmentColor,
  activeValue,
  onSegmentClick,
  testId,
}: CloudPriorityBarsProps) {
  const total = segments.reduce((sum, item) => sum + item.sessions, 0);
  return (
    <div data-testid={testId} className="space-y-1.5">
      <p className="text-sm font-medium text-foreground">{title}</p>
      <div
        role="img"
        aria-label={`${title}占比：${segments.map((item) => `${item.label} ${item.sessions} 个`).join('，')}`}
        className="flex h-3 w-full overflow-hidden rounded-full bg-muted"
      >
        {total > 0
          ? segments.map((segment) => {
              if (segment.sessions <= 0) return null;
              return (
                <div
                  key={segment.key}
                  className={segmentColor[segment.key] ?? 'bg-muted'}
                  style={{ width: `${segment.percent}%` }}
                  title={`${segment.label} ${segment.sessions} 个（${segment.percent}%）`}
                />
              );
            })
          : null}
      </div>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        {segments.map((segment) => (
          <SegmentPiece
            key={segment.key}
            segment={segment}
            colorClass={segmentColor[segment.key] ?? 'bg-muted'}
            active={Boolean(segment.filterValue && activeValue === segment.filterValue)}
            onClick={onSegmentClick}
            testId={testId}
          />
        ))}
      </div>
    </div>
  );
}
