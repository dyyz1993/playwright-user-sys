/** 时间范围预设：与 URL 参数 range 对应；默认近 7 天 */
export const CLOUD_RANGE_VALUES = ['today', '7d', '30d', 'month', 'custom'] as const;
export type CloudRange = (typeof CLOUD_RANGE_VALUES)[number];

export const CLOUD_RANGE_LABEL: Record<CloudRange, string> = {
  today: '今天',
  '7d': '近 7 天',
  '30d': '近 30 天',
  month: '本月',
  custom: '自定义',
};

export const CLOUD_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

/** 流水的放置方式（落库口径：请求点名只要云端 → cloud_only；调度自动落到云端 → auto） */
export const CLOUD_PLACEMENT_VALUES = ['cloud_only', 'auto'] as const;
export type CloudPlacement = (typeof CLOUD_PLACEMENT_VALUES)[number];

export const CLOUD_PLACEMENT_LABEL: Record<CloudPlacement, string> = {
  cloud_only: '点名云端',
  auto: '自动兜底',
};

export const CLOUD_PLACEMENT_DESCRIPTION: Record<CloudPlacement, string> = {
  cloud_only: '请求点名只要云端（cloud: true）',
  auto: '本地主力 / 扩容都没有空位时自动落到云端',
};

/** 流水筛选支持的结束原因：以接口契约的枚举为准；映射里多出的值只影响文案兜底 */
export const CLOUD_END_REASON_VALUES = [
  'released',
  'disconnected',
  'idle_timeout',
  'activity_timeout',
  'remote_disconnected',
  'machine_offline',
  'expired',
  'swept',
] as const;
export type CloudEndReason = (typeof CLOUD_END_REASON_VALUES)[number];

/** 结束原因 → 中文含义（映射里没有的取值原样显示英文，不报错） */
export const CLOUD_END_REASON_LABEL: Record<string, string> = {
  released: '主动释放',
  disconnected: '断开',
  idle_timeout: '空闲回收',
  activity_timeout: '无活动回收',
  remote_disconnected: '远端连接断开（厂商回收或发版）',
  machine_offline: '网关离线',
  resource_pressure: '资源紧张回收',
  expired: '其它过期',
  swept: '兜底清理',
};

/** 汇总卡里「在跑 N」的文案 */
export const CLOUD_PAGE_DESCRIPTION = '云端是兜底容量：本地机器满了或不可用时才介入';
