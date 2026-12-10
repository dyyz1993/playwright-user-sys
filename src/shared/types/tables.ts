import { UserRole, UserStatus, SessionStatus, WebhookEventType } from './index.js';

export interface UserRow {
  id: number;
  username: string;
  password: string;
  email: string | null;
  role: UserRole;
  status: UserStatus;
  credits: number;
  api_key: string | null;
  webhook_url: string | null;
  /** 是否允许使用云端浏览器（0/1）；调度按它决定放置意图，默认 0 */
  allow_cloud: number;
  created_at: string;
  updated_at: string;
}

export interface SessionRow {
  id: string;
  user_id: number;
  machine_id: string | null;
  port: number | null;
  status: SessionStatus;
  options: string | null;
  /** 会话实际落在哪类机器（local / remote，启动成功时的快照） */
  backend_type: string;
  /** 远程会话的 provider 名；本地会话为 null */
  remote_provider: string | null;
  /** 厂商会话 id；本地会话为 null */
  remote_session_id: string | null;
  start_time: string | null;
  end_time: string | null;
  disconnected_at: string | null;
  duration: number;
  credits_used: number;
  screenshot_url: string | null;
  last_activity: string | null;
  error_message: string | null;
  created_at: string;
  updated_at: string;
}

export interface MachineRow {
  id: string;
  hostname: string;
  ip: string;
  grpc_port: number | null;
  proxy_port: number | null;
  /** 机器自报的健康检查 HTTP 端口（管理端取截图按它回源）；没报过为 null */
  health_port: number | null;
  cpu_usage: number;
  memory_usage: number;
  disk_usage: number;
  instance_count: number;
  max_instances: number;
  status: string;
  /** 机器类型（local 本地 / remote 云端网关），机器端注册自报 */
  backend_type: string;
  /** 调度档位（primary / overflow / fallback），管理员可改 */
  scheduling_tier: string;
  /** 云端网关自报的 provider 列表（JSON 数组文本）；本地机器为 null */
  remote_providers: string | null;
  last_seen: string;
  created_at: string;
  updated_at: string;
}

export interface CreditHistoryRow {
  id: number;
  user_id: number;
  action: string;
  amount: number;
  balance_after: number;
  description: string | null;
  metadata: string | null;
  created_at: string;
  updated_at: string;
}

export interface OperationLogRow {
  id: number;
  admin_id: number;
  action: string;
  details: string | null;
  target_user_id: number | null;
  created_at: string;
  updated_at: string;
}

export interface WebhookEventRow {
  id: number;
  user_id: number;
  event_type: WebhookEventType;
  payload: string;
  delivered: boolean;
  attempts: number;
  last_attempt: string | null;
  error: string | null;
  created_at: string;
  updated_at: string;
}

export interface RequestLogRow {
  id: number;
  user_id: number | null;
  method: string;
  path: string;
  status_code: number;
  ip: string | null;
  user_agent: string | null;
  response_time: number | null;
  created_at: string;
  updated_at: string;
}

/** 云端浏览器用量流水（一个云端会话一行）；DECIMAL 列在 MySQL 下读出来是字符串、sqlite 下是数字 */
export interface RemoteBrowserUsageRow {
  id: number;
  session_id: string;
  user_id: number;
  machine_id: string | null;
  /** provider 名（机器端 remote_providers 里的 name，如 cf-free） */
  provider: string;
  /** provider 类型（对应价目表的 kind；机器没自报时为 unknown） */
  provider_kind: string;
  provider_session_id: string | null;
  scheduling_tier: string;
  /** auto 自动放置 / cloud_only 请求显式只要云端 */
  placement: string;
  /** 厂商会话创建时刻（墙钟）；总览按天 / 额度窗口都按它归组 */
  started_at: string;
  /** 当前段的墙钟起点：开记录 = started_at，保活期内重连后 = 重连时刻 */
  segment_started_at: string;
  ended_at: string | null;
  /** 结算时写：多段墙钟合计（断开 → 保活重连 → 再结束按两段相加） */
  duration_seconds: number;
  end_reason: string | null;
  pricing_id: number | null;
  /** 以下四列是开记录时的价目快照：事后改价不影响历史 */
  unit_price_per_hour: number | string;
  currency: string;
  billing_increment_seconds: number;
  free_daily_seconds: number | null;
  free_monthly_seconds: number | null;
  quota_reset_hour_utc: number;
  /** 按粒度向上取整后的计费秒数；estimated_cost 是它的全价费用（不含免费额度） */
  billable_seconds: number;
  estimated_cost: number | string;
  /** 免费额度抵扣：先当日后当月，两列分开记（当月合计不能把当日部分重复算进去） */
  free_daily_used_seconds: number;
  free_monthly_used_seconds: number;
  free_quota_seconds: number;
  /** 抵扣后的费用 */
  charged_cost: number | string;
  created_at: string;
  updated_at: string;
}

/** 云端浏览器价目（每个 provider kind 一行，管理员可改） */
export interface RemoteProviderPricingRow {
  id: number;
  provider_kind: string;
  display_name: string;
  currency: string;
  price_per_hour: number | string;
  billing_increment_seconds: number;
  free_daily_seconds: number | null;
  free_monthly_seconds: number | null;
  /** 每日免费额度的重置时刻（UTC 小时；Cloudflare 是 0） */
  quota_reset_hour_utc: number;
  /** 本系统的每日预算（秒）；NULL = 不限。用完后不再往这一家的网关派会话 */
  daily_budget_seconds: number | null;
  source_url: string | null;
  notes: string | null;
  updated_by: number | null;
  created_at: string;
  updated_at: string;
}

/** 云端浏览器对账（某期某家的厂商数字 vs 系统数字） */
export interface RemoteUsageReconciliationRow {
  id: number;
  /** 如 2026-12（月）或 2026-12-10（日） */
  period: string;
  provider_kind: string;
  /** 系统按流水算出的数字（录入时由服务端计算） */
  our_seconds: number;
  our_cost: number | string;
  /** 管理员从厂商后台抄的数字 */
  reported_seconds: number | null;
  reported_cost: number | string | null;
  entered_by: number | null;
  note: string | null;
  created_at: string;
  updated_at: string;
}
