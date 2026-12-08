import type { DateRangePreset } from '@/components/shared/FilterBar';
import type { SessionListParams } from './schemas';

/** 进行中的会话状态（影响轮询档位与确认框文案） */
export const ACTIVE_SESSION_STATUSES = ['created', 'connected'] as const;

/** 可以重新连接查看器的会话状态（与后端 isSessionReconnectable 对齐） */
export const VIEWABLE_SESSION_STATUSES = ['created', 'connected', 'disconnected'] as const;

/** 可以执行结束会话的状态（已完成/已过期返回 409，不给入口） */
export const RELEASABLE_SESSION_STATUSES = ['created', 'connected', 'disconnected', 'error'] as const;

/** 状态筛选下拉选项（按接口口径：active / ended / error） */
export const SESSION_STATUS_OPTIONS: { value: SessionListParams['status']; label: string }[] = [
  { value: undefined, label: '全部状态' },
  { value: 'active', label: '进行中' },
  { value: 'ended', label: '已结束' },
  { value: 'error', label: '异常' },
];

/** 日期范围预设选项与统计口径说明文案 */
export const SESSION_DATE_RANGE_OPTIONS: { value: DateRangePreset; label: string; scopeLabel: string }[] = [
  { value: 'all', label: '全部', scopeLabel: '全部时间' },
  { value: 'today', label: '今天', scopeLabel: '今天' },
  { value: 'yesterday', label: '昨天', scopeLabel: '昨天' },
  { value: 'week', label: '本周', scopeLabel: '本周（从周日算起）' },
  { value: 'month', label: '本月', scopeLabel: '本月（从 1 日算起）' },
  { value: 'custom', label: '自定义', scopeLabel: '自定义' },
];

export const SESSION_PAGE_SIZE_OPTIONS = [20, 50, 100] as const;

/** 轮询两档间隔：有进行中会话 15 秒，无进行中会话 60 秒 */
export const POLL_INTERVAL_MS = 15_000;
export const IDLE_POLL_INTERVAL_MS = 60_000;

/** 自动刷新偏好的存储键（@/lib/storage 会自动加 pus-admin. 前缀） */
export const AUTO_REFRESH_STORAGE_KEY = 'sessions.autoRefresh';

/** 批量结束上限（与接口及 config.limits.maxSessionBatch 对齐） */
export const MAX_SESSION_BATCH_LIMIT = 500;
