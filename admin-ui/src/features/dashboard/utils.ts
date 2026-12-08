import { format } from 'date-fns';
import {
  IDLE_POLL_INTERVAL_MS,
  POLL_INTERVAL_MS,
  RECONNECTABLE_SESSION_STATUSES,
  USAGE_CRITICAL_THRESHOLD,
} from './constants';
import type { QuickCreateUserPayload, QuickRechargePayload } from './types';

/** 备注去空格后为空就不带 reason 字段 */
export function buildRechargeBody(values: { amount: number; reason: string }): QuickRechargePayload {
  const reason = values.reason.trim();
  return reason ? { amount: values.amount, reason } : { amount: values.amount };
}

/** 邮箱去空格后为空时不带 email 字段（后端对空字符串会报 400）；密码原样保留 */
export function buildCreateUserBody(values: {
  username: string;
  password: string;
  email: string;
  role: 'user' | 'admin';
  credits: number;
}): QuickCreateUserPayload {
  const email = values.email.trim();
  const base: QuickCreateUserPayload = {
    username: values.username.trim(),
    password: values.password,
    role: values.role,
    credits: values.credits,
  };
  return email ? { ...base, email } : base;
}

export function getUsageLevel(value: number): 'normal' | 'critical' {
  return value >= USAGE_CRITICAL_THRESHOLD ? 'critical' : 'normal';
}

/** 统计卡轮询两档间隔：有进行中的会话 15 秒一次，没有或未返回 60 秒一次 */
export function getStatsPollInterval(activeSessions: number | undefined): number {
  return activeSessions && activeSessions > 0 ? POLL_INTERVAL_MS : IDLE_POLL_INTERVAL_MS;
}

/** 与后端 isSessionReconnectable 口径一致：仅 created / connected / disconnected 可打开查看器 */
export function isSessionReconnectable(status: string): boolean {
  return RECONNECTABLE_SESSION_STATUSES.has(status);
}

/** 在线率四舍五入取整；总机器数为 0 时返回 null（避免出现 NaN%） */
export function calcOnlineRate(onlineMachines: number, totalMachines: number): number | null {
  if (totalMachines <= 0) return null;
  return Math.round((onlineMachines / totalMachines) * 100);
}

/** 取三个查询里最新的成功时间戳，格式化为「更新于 HH:mm:ss」；均未成功过时返回「尚未加载」 */
export function formatUpdatedAt(timestamp: number): string {
  if (!Number.isFinite(timestamp) || timestamp <= 0) return '尚未加载';
  return `更新于 ${format(new Date(timestamp), 'HH:mm:ss')}`;
}
