import type { SelectFilterOption } from '@/components/shared/FilterBar';

export const USER_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

export const RECHARGE_MIN = 1 as const;
export const RECHARGE_MAX = 1_000_000 as const;
export const RECHARGE_PRESETS = [100, 500, 1000] as const;

export const BATCH_MAX = 100 as const;

export const USER_SORT_COLUMNS = ['username', 'email', 'credits', 'created_at'] as const;

export const DRAWER_SESSION_PAGE_SIZE = 5 as const;
export const DRAWER_LOG_PAGE_SIZE = 10 as const;

export const BATCH_CREATE_MIN = 1 as const;
export const BATCH_CREATE_MAX = 20 as const;
export const BATCH_CREATE_DEFAULT_COUNT = 5 as const;
export const BATCH_PREFIX_MIN = 3 as const;
export const BATCH_PREFIX_MAX = 30 as const;

export const PASSWORD_PATTERN = /^(?=.*[a-z])(?=.*[A-Z])(?=.*\d)/;

export const ACTIVE_SESSIONS_ERROR_CODE = 'user_has_active_sessions' as const;
export const ACTIVE_SESSIONS_ERROR_MESSAGE = '该用户还有进行中的会话，请先结束' as const;

export const PLACEHOLDER_API_KEY_DOTS = '••••••••••••••••' as const;

export const ROLE_OPTIONS: SelectFilterOption<'admin' | 'user'>[] = [
  { value: undefined, label: '全部角色' },
  { value: 'admin', label: '管理员' },
  { value: 'user', label: '普通用户' },
];

export const STATUS_OPTIONS: SelectFilterOption<'active' | 'inactive'>[] = [
  { value: undefined, label: '全部状态' },
  { value: 'active', label: '正常' },
  { value: 'inactive', label: '已停用' },
];
