export const STORAGE_SORTABLE_COLUMNS = ['totalSize', 'username', 'sessionsSize', 'sharedSize'] as const;

export const STORAGE_DEFAULT_SORT = {
  field: 'totalSize',
  order: 'desc',
} as const;

export const STORAGE_PAGE_SIZE_OPTIONS = [10, 20, 50, 100] as const;

export const STORAGE_CLEANUP_TYPES = ['sessions', 'shared', 'all'] as const;
export type StorageCleanupType = (typeof STORAGE_CLEANUP_TYPES)[number];

export const STORAGE_CLEANUP_TYPE_LABEL: Record<StorageCleanupType, string> = {
  sessions: '会话数据',
  shared: '共享数据',
  all: '全部数据',
};

export const STORAGE_CLEANUP_TYPE_DESCRIPTION: Record<StorageCleanupType, string> = {
  sessions:
    '会删除这些用户的会话数据（每个会话的浏览器配置目录）。有进行中的会话的用户会跳过，正在运行的会话不受影响。此操作不可撤销。',
  shared: '会删除这些用户的共享数据目录。之后新建的会话会得到一个空的共享目录。此操作不可撤销。',
  all: '会同时删除会话数据和共享数据；有进行中的会话的用户会跳过会话数据。此操作不可撤销。',
};

export const CLEANUP_DAYS_DEFAULT = 30;
export const CLEANUP_DAYS_MIN = 1;
export const CLEANUP_DAYS_MAX = 3650;

export const STORAGE_DATA_HINT =
  '会话数据：进行中的会话各自的浏览器目录，会话结束后自动删除 · 共享数据：保留登录状态用的目录，长期没有使用会自动清理';
