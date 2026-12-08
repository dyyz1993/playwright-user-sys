export type StatusTone = 'success' | 'warning' | 'error' | 'info' | 'neutral';
export type StatusView = { label: string; tone: StatusTone };

/** 映射表里没有的取值（后端新增了状态、或者传了 null）：显示原值 + 中性色，不报错 */
function defineView<T extends Record<string, StatusView>>(views: T) {
  return (value: string | null | undefined): StatusView =>
    value != null && Object.hasOwn(views, value) ? views[value] : { label: value ?? '—', tone: 'neutral' };
}

export const sessionStatusView = defineView({
  created: { label: '创建中', tone: 'info' },
  connected: { label: '进行中', tone: 'success' },
  disconnected: { label: '已断开', tone: 'warning' },
  expired: { label: '已过期', tone: 'neutral' },
  completed: { label: '已完成', tone: 'neutral' },
  error: { label: '异常', tone: 'error' },
});
export const machineStatusView = defineView({
  online: { label: '在线', tone: 'success' },
  offline: { label: '离线', tone: 'neutral' },
  busy: { label: '繁忙', tone: 'warning' },
});
export const machineHealthView = defineView({
  healthy: { label: '健康', tone: 'success' },
  warning: { label: '警告', tone: 'warning' },
  offline: { label: '离线', tone: 'neutral' },
  unknown: { label: '未知', tone: 'neutral' },
});
export const userStatusView = defineView({
  active: { label: '正常', tone: 'success' },
  inactive: { label: '已停用', tone: 'warning' },
  suspended: { label: '已封禁', tone: 'error' },
});
export const roleView = defineView({
  admin: { label: '管理员', tone: 'info' },
  user: { label: '普通用户', tone: 'neutral' },
});
export const creditTypeView = defineView({
  recharge: { label: '充值', tone: 'success' },
  use: { label: '消耗', tone: 'neutral' },
  refund: { label: '退还', tone: 'info' },
});
export const healthCheckView = defineView({
  healthy: { label: '健康', tone: 'success' },
  unhealthy: { label: '异常', tone: 'error' },
});
