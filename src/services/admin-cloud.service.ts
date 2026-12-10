import { db } from '../config/database.js';
import { logger } from '@shared/utils/logger.js';
import type { Knex } from 'knex';
import { RemotePricingModel } from '../models/remote/remote-pricing.model.js';
import type { PricingUpsertPatch } from '../models/remote/remote-pricing.model.js';
import { RemoteReconciliationModel, parseReconciliationPeriod } from '../models/remote/remote-reconciliation.model.js';
import type { RemoteBrowserUsageRow } from '@shared/types/tables.js';
import { startOfQuotaDay, toMicros, fromMicros } from '../models/remote/usage-math.js';
import { RemoteUsageModel } from '../models/remote/remote-usage.model.js';
import { toEpochMs } from '../utils/time.js';

/**
 * 管理后台「云端浏览器」的接口服务层（PR-2b）：总览 / 流水 / 价目 / 对账。
 * 费用一律按微元（百万分之一货币单位）整数累计后再转回定点数，不做浮点累加。
 *
 * 总览把区间内的流水行一次取回、在内存里分组（云端是兜底容量，量小；SQL 的 SUM 在
 * sqlite 下是浮点、MySQL 下是 DECIMAL 字符串，两种口径不好统一，内存按微元累计最稳）。
 */

export interface CloudWindow {
  from: Date | null;
  to: Date | null;
}

/** from / to（YYYY-MM-DD）→ started_at 的 UTC 日边界左闭右开区间 */
export function resolveCloudWindow(from?: string, to?: string): CloudWindow {
  return {
    from: from ? new Date(Date.parse(`${from}T00:00:00.000Z`)) : null,
    to: to ? new Date(Date.parse(`${to}T00:00:00.000Z`) + 24 * 3600 * 1000) : null,
  };
}

function applyWindow(builder: Knex.QueryBuilder, column: string, window: CloudWindow): void {
  if (window.from) {
    builder.where(column, '>=', window.from);
  }
  if (window.to) {
    builder.where(column, '<', window.to);
  }
}

/** 单条 DECIMAL 值 → 微元整数（MySQL 读出字符串、sqlite 读出数字，这里归一；非法值按 0） */
function moneyMicros(value: unknown): number {
  return toMicros(value);
}

function num(value: unknown): number {
  const n = Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

function isoOrNull(value: unknown): string | null {
  const ms = toEpochMs(value);
  return ms === null ? null : new Date(ms).toISOString();
}

export interface CloudOverviewResponse {
  summary: {
    sessions: number;
    totalSeconds: number;
    estimatedCost: number;
    freeQuotaSeconds: number;
    chargedCost: number;
    activeSessions: number;
  };
  daily: Array<{ date: string; sessions: number; seconds: number; estimatedCost: number }>;
  byProviderKind: Array<{
    providerKind: string;
    sessions: number;
    seconds: number;
    estimatedCost: number;
    freeQuotaSeconds: number;
    unitPricePerHour: number;
    currency: string;
    billingIncrementSeconds: number;
    freeDailySeconds: number | null;
    freeMonthlySeconds: number | null;
    dailyBudgetSeconds: number | null;
    todayBillableSeconds: number;
  }>;
  byAccount: Array<{
    userId: number;
    username: string | null;
    sessions: number;
    seconds: number;
    estimatedCost: number;
  }>;
  byTier: Array<{ schedulingTier: string; sessions: number; seconds: number; estimatedCost: number }>;
  /** 按放置方式（auto 系统兜底 / cloud_only 请求点名云端），口径与 byTier 一致 */
  byPlacement: Array<{ placement: string; sessions: number; seconds: number; estimatedCost: number }>;
  byEndReason: Array<{ endReason: string; sessions: number }>;
}

/** 总览：区间内汇总卡片 + 按天 / 按账号 / 按档位 / 按放置方式 / 按结束原因分组；按 provider kind 附当前价目与当日已用 */
export async function getCloudOverview(window: CloudWindow): Promise<CloudOverviewResponse> {
  const rowsQuery = db('remote_browser_usage').select(
    'user_id',
    'provider_kind',
    'scheduling_tier',
    'placement',
    'end_reason',
    'started_at',
    'duration_seconds',
    'billable_seconds',
    'estimated_cost',
    'free_quota_seconds',
    'charged_cost'
  );
  applyWindow(rowsQuery, 'started_at', window);

  const [rows, activeAgg, pricingRows] = await Promise.all([
    rowsQuery,
    db('remote_browser_usage').whereNull('ended_at').count('id as count').first(),
    RemotePricingModel.list(),
  ]);

  // 汇总卡片
  let totalSeconds = 0;
  let estimatedMicros = 0;
  let freeQuotaSeconds = 0;
  let chargedMicros = 0;
  for (const row of rows) {
    totalSeconds += num(row.duration_seconds);
    estimatedMicros += moneyMicros(row.estimated_cost);
    freeQuotaSeconds += num(row.free_quota_seconds);
    chargedMicros += moneyMicros(row.charged_cost);
  }

  // 分组累计（按天 / 按账号 / 按档位 / 按 kind / 按结束原因），一次遍历
  interface GroupAcc {
    sessions: number;
    seconds: number;
    micros: number;
  }
  const newAcc = (): GroupAcc => ({ sessions: 0, seconds: 0, micros: 0 });
  const byDay = new Map<string, GroupAcc>();
  const byUser = new Map<number, GroupAcc>();
  const usernames = new Map<number, string | null>();
  const byTier = new Map<string, GroupAcc>();
  const byPlacement = new Map<string, GroupAcc>();
  const byKind = new Map<string, GroupAcc>();
  const freeByKind = new Map<string, number>();
  const byReason = new Map<string, number>();

  for (const row of rows) {
    const startedMs = toEpochMs(row.started_at);
    if (startedMs !== null) {
      const date = new Date(startedMs).toISOString().slice(0, 10);
      const day = byDay.get(date) ?? newAcc();
      day.sessions += 1;
      day.seconds += num(row.duration_seconds);
      day.micros += moneyMicros(row.estimated_cost);
      byDay.set(date, day);
    }

    const userId = Number(row.user_id);
    const user = byUser.get(userId) ?? newAcc();
    user.sessions += 1;
    user.seconds += num(row.duration_seconds);
    user.micros += moneyMicros(row.estimated_cost);
    byUser.set(userId, user);

    const tier = String(row.scheduling_tier);
    const tierAcc = byTier.get(tier) ?? newAcc();
    tierAcc.sessions += 1;
    tierAcc.seconds += num(row.duration_seconds);
    tierAcc.micros += moneyMicros(row.estimated_cost);
    byTier.set(tier, tierAcc);

    // 按放置方式（auto 系统兜底 / cloud_only 点名云端），口径与 byTier 完全一样
    const placement = String(row.placement);
    const placementAcc = byPlacement.get(placement) ?? newAcc();
    placementAcc.sessions += 1;
    placementAcc.seconds += num(row.duration_seconds);
    placementAcc.micros += moneyMicros(row.estimated_cost);
    byPlacement.set(placement, placementAcc);

    const kind = String(row.provider_kind);
    const kindAcc = byKind.get(kind) ?? newAcc();
    kindAcc.sessions += 1;
    kindAcc.seconds += num(row.duration_seconds);
    kindAcc.micros += moneyMicros(row.estimated_cost);
    byKind.set(kind, kindAcc);
    freeByKind.set(kind, (freeByKind.get(kind) ?? 0) + num(row.free_quota_seconds));

    if (row.end_reason !== null && row.end_reason !== undefined) {
      byReason.set(String(row.end_reason), (byReason.get(String(row.end_reason)) ?? 0) + 1);
    }
  }

  // 账号用户名：区间内的用户批量查一次（left join 会把行数放大，分组放内存做）
  const userIds = [...byUser.keys()];
  if (userIds.length > 0) {
    const userRows = await db('users').whereIn('id', userIds).select('id', 'username');
    for (const userRow of userRows) {
      usernames.set(Number(userRow.id), userRow.username ?? null);
    }
  }

  // 当日已用（按价目的重置时刻算当日窗口，UTC）；与查询窗口无关，看的永远是「今天」。
  // 口径与预算护栏共用（RemoteUsageModel.sumBillableSecondsSince）：已结 billable + 在跑流水按运行秒数取整
  const now = new Date();
  const todayBillable = new Map<string, number>();
  for (const pricing of pricingRows) {
    if (pricing.daily_budget_seconds === null && pricing.free_daily_seconds === null) {
      continue;
    }
    const dayStart = startOfQuotaDay(now, Number(pricing.quota_reset_hour_utc) || 0);
    todayBillable.set(
      pricing.provider_kind,
      await RemoteUsageModel.sumBillableSecondsSince(pricing.provider_kind, dayStart, now)
    );
  }

  const daily = [...byDay.entries()]
    .map(([date, acc]) => ({
      date,
      sessions: acc.sessions,
      seconds: acc.seconds,
      estimatedCost: fromMicros(acc.micros),
    }))
    .sort((a, b) => a.date.localeCompare(b.date));

  const byProviderKind = [...byKind.keys()].sort().map((kind) => {
    const pricing = pricingRows.find((item) => item.provider_kind === kind);
    return {
      providerKind: kind,
      sessions: byKind.get(kind)?.sessions ?? 0,
      seconds: byKind.get(kind)?.seconds ?? 0,
      estimatedCost: fromMicros(byKind.get(kind)?.micros ?? 0),
      freeQuotaSeconds: freeByKind.get(kind) ?? 0,
      unitPricePerHour: pricing ? fromMicros(moneyMicros(pricing.price_per_hour)) : 0,
      currency: pricing?.currency ?? 'USD',
      billingIncrementSeconds: pricing ? num(pricing.billing_increment_seconds) || 1 : 1,
      freeDailySeconds: pricing && pricing.free_daily_seconds !== null ? num(pricing.free_daily_seconds) : null,
      freeMonthlySeconds: pricing && pricing.free_monthly_seconds !== null ? num(pricing.free_monthly_seconds) : null,
      dailyBudgetSeconds: pricing && pricing.daily_budget_seconds !== null ? num(pricing.daily_budget_seconds) : null,
      todayBillableSeconds: todayBillable.get(kind) ?? 0,
    };
  });

  const byAccount = [...byUser.entries()]
    .map(([userId, acc]) => ({
      userId,
      username: usernames.get(userId) ?? null,
      sessions: acc.sessions,
      seconds: acc.seconds,
      estimatedCost: fromMicros(acc.micros),
    }))
    .sort((a, b) => b.sessions - a.sessions || a.userId - b.userId);

  const byTierList = [...byTier.entries()]
    .map(([tier, acc]) => ({
      schedulingTier: tier,
      sessions: acc.sessions,
      seconds: acc.seconds,
      estimatedCost: fromMicros(acc.micros),
    }))
    .sort((a, b) => b.sessions - a.sessions);

  const byPlacementList = [...byPlacement.entries()]
    .map(([placement, acc]) => ({
      placement,
      sessions: acc.sessions,
      seconds: acc.seconds,
      estimatedCost: fromMicros(acc.micros),
    }))
    .sort((a, b) => b.sessions - a.sessions || a.placement.localeCompare(b.placement));

  const byEndReason = [...byReason.entries()]
    .map(([endReason, sessions]) => ({ endReason, sessions }))
    .sort((a, b) => b.sessions - a.sessions);

  return {
    summary: {
      sessions: rows.length,
      totalSeconds,
      estimatedCost: fromMicros(estimatedMicros),
      freeQuotaSeconds,
      chargedCost: fromMicros(chargedMicros),
      activeSessions: Number(activeAgg?.count ?? 0) || 0,
    },
    daily,
    byProviderKind,
    byAccount,
    byTier: byTierList,
    byPlacement: byPlacementList,
    byEndReason,
  };
}

export interface CloudUsageQuery {
  window: CloudWindow;
  userId?: number;
  machineId?: string;
  provider?: string;
  providerKind?: string;
  endReason?: string;
  /** 放置方式等值过滤：cloud_only 点名云端 / auto 系统兜底 */
  placement?: string;
  page: number;
  limit: number;
}

export interface CloudUsageItem {
  id: number;
  sessionId: string;
  userId: number;
  username: string | null;
  machineId: string | null;
  machineHostname: string | null;
  provider: string;
  providerKind: string;
  providerSessionId: string | null;
  schedulingTier: string;
  placement: string;
  startedAt: string;
  endedAt: string | null;
  durationSeconds: number;
  endReason: string | null;
  currency: string;
  unitPricePerHour: number;
  billingIncrementSeconds: number;
  freeDailySeconds: number | null;
  freeMonthlySeconds: number | null;
  billableSeconds: number;
  estimatedCost: number;
  freeQuotaSeconds: number;
  chargedCost: number;
}

/** 流水分页：按开始时间倒序；筛选条件与总览同源，两边的数字对得上 */
export async function listCloudUsage(
  query: CloudUsageQuery
): Promise<{ items: CloudUsageItem[]; total: number; page: number; limit: number; totalPages: number }> {
  const applyFilters = (builder: Knex.QueryBuilder): void => {
    applyWindow(builder, 'remote_browser_usage.started_at', query.window);
    if (query.userId !== undefined) {
      builder.where('remote_browser_usage.user_id', query.userId);
    }
    if (query.machineId) {
      builder.where('remote_browser_usage.machine_id', query.machineId);
    }
    if (query.provider) {
      builder.where('remote_browser_usage.provider', query.provider);
    }
    if (query.providerKind) {
      builder.where('remote_browser_usage.provider_kind', query.providerKind);
    }
    if (query.endReason) {
      builder.where('remote_browser_usage.end_reason', query.endReason);
    }
    if (query.placement) {
      builder.where('remote_browser_usage.placement', query.placement);
    }
  };

  const countQuery = db('remote_browser_usage');
  applyFilters(countQuery);
  const totalAgg = await countQuery.count('id as count').first();
  const total = Number(totalAgg?.count ?? 0) || 0;

  const rowsQuery = db('remote_browser_usage')
    .select('remote_browser_usage.*', 'users.username as username', 'machines.hostname as machine_hostname')
    .leftJoin('users', 'remote_browser_usage.user_id', 'users.id')
    .leftJoin('machines', 'remote_browser_usage.machine_id', 'machines.id');
  applyFilters(rowsQuery);
  const rows = (await rowsQuery
    .orderBy('remote_browser_usage.started_at', 'desc')
    .orderBy('remote_browser_usage.id', 'desc')
    .limit(query.limit)
    .offset((query.page - 1) * query.limit)) as Array<
    RemoteBrowserUsageRow & { username: string | null; machine_hostname: string | null }
  >;

  const items: CloudUsageItem[] = rows.map((row) => ({
    id: Number(row.id),
    sessionId: row.session_id,
    userId: Number(row.user_id),
    username: row.username ?? null,
    machineId: row.machine_id ?? null,
    machineHostname: row.machine_hostname ?? null,
    provider: row.provider,
    providerKind: row.provider_kind,
    providerSessionId: row.provider_session_id ?? null,
    schedulingTier: row.scheduling_tier,
    placement: row.placement,
    startedAt: isoOrNull(row.started_at) ?? '',
    endedAt: isoOrNull(row.ended_at),
    durationSeconds: num(row.duration_seconds),
    endReason: row.end_reason ?? null,
    currency: row.currency,
    unitPricePerHour: fromMicros(moneyMicros(row.unit_price_per_hour)),
    billingIncrementSeconds: num(row.billing_increment_seconds) || 1,
    freeDailySeconds: row.free_daily_seconds === null ? null : num(row.free_daily_seconds),
    freeMonthlySeconds: row.free_monthly_seconds === null ? null : num(row.free_monthly_seconds),
    billableSeconds: num(row.billable_seconds),
    estimatedCost: fromMicros(moneyMicros(row.estimated_cost)),
    freeQuotaSeconds: num(row.free_quota_seconds),
    chargedCost: fromMicros(moneyMicros(row.charged_cost)),
  }));

  return {
    items,
    total,
    page: query.page,
    limit: query.limit,
    totalPages: Math.ceil(total / query.limit),
  };
}

// ---------- 价目 ----------

/** 改价目（upsert）。返回改前改后两份行，审计日志由路由层写 */
export async function updateCloudPricing(kind: string, patch: PricingUpsertPatch, adminId: number) {
  const before = await RemotePricingModel.findByKind(kind);
  const after = await RemotePricingModel.upsert(kind, patch, adminId);
  // 预算护栏的缓存里可能存着这家旧的预算结论，改完立刻作废
  const { resetCloudBudgetCache } = await import('./cloud-budget.service.js');
  resetCloudBudgetCache();
  logger.info(`云端浏览器价目已更新 (${kind})`);
  return { before, after };
}

export async function listCloudPricing() {
  const rows = await RemotePricingModel.list();
  return rows.map((row) => ({
    id: Number(row.id),
    providerKind: row.provider_kind,
    displayName: row.display_name,
    currency: row.currency,
    pricePerHour: fromMicros(moneyMicros(row.price_per_hour)),
    billingIncrementSeconds: num(row.billing_increment_seconds) || 1,
    freeDailySeconds: row.free_daily_seconds === null ? null : num(row.free_daily_seconds),
    freeMonthlySeconds: row.free_monthly_seconds === null ? null : num(row.free_monthly_seconds),
    quotaResetHourUtc: num(row.quota_reset_hour_utc),
    dailyBudgetSeconds: row.daily_budget_seconds === null ? null : num(row.daily_budget_seconds),
    sourceUrl: row.source_url ?? null,
    notes: row.notes ?? null,
    updatedAt: isoOrNull(row.updated_at) ?? '',
  }));
}

// ---------- 对账 ----------

export interface UpsertReconciliationParams {
  period: string;
  providerKind: string;
  reportedSeconds: number | null;
  reportedCost: number | null;
  note: string | null;
  adminId: number;
}

/** 录入 / 更新某期某家的厂商数字；our_seconds / our_cost 由服务端按流水算出 */
export async function upsertCloudReconciliation(params: UpsertReconciliationParams) {
  const window = parseReconciliationPeriod(params.period);
  if (!window) {
    throw new Error('对账期无效');
  }
  const after = await RemoteReconciliationModel.upsertWithOurNumbers(
    {
      period: params.period,
      providerKind: params.providerKind,
      reportedSeconds: params.reportedSeconds,
      reportedCost: params.reportedCost,
      note: params.note,
      enteredBy: params.adminId,
    },
    { start: window.start, end: window.end }
  );
  return { after };
}

export async function listCloudReconciliation(period?: string) {
  const rows = await RemoteReconciliationModel.list(period ? { period } : {});
  return rows.map((row) => {
    const reportedSeconds = row.reported_seconds === null ? null : num(row.reported_seconds);
    return {
      id: Number(row.id),
      period: row.period,
      providerKind: row.provider_kind,
      ourSeconds: num(row.our_seconds),
      ourCost: fromMicros(moneyMicros(row.our_cost)),
      reportedSeconds,
      reportedCost: row.reported_cost === null ? null : fromMicros(moneyMicros(row.reported_cost)),
      // 差额 = 我们记的 − 厂商认的；正数 = 厂商认的更多（我们漏记），负数反之
      differenceSeconds: reportedSeconds === null ? null : num(row.our_seconds) - reportedSeconds,
      enteredBy: row.entered_by === null ? null : Number(row.entered_by),
      note: row.note ?? null,
      updatedAt: isoOrNull(row.updated_at) ?? '',
    };
  });
}
