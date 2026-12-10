import { db } from '../config/database.js';
import { logger } from '@shared/utils/logger.js';
import { startOfQuotaDay } from '../models/remote/usage-math.js';

/**
 * 云端预算护栏（PR-2b）：某家 provider kind 的当日用量达到 daily_budget_seconds 后，
 * 这一家算「用完」。选机器时把「所有 provider 都用完」的云端网关当作已满剔除，
 * 在派发前就拦住，不会产生「派过去再被 429 拒掉」的熔断计数。
 *
 * 汇总结果做 10 秒进程内缓存（每次建会话都去汇总太贵）；UTC 零点后旧缓存最迟 10 秒内失效，
 * 足够恢复派发。注入时钟的 now 同时用于窗口起点与缓存过期判断，便于测试。
 */

export const BUDGET_CACHE_TTL_MS = 10_000;

interface BudgetCacheEntry {
  /** 缓存到这个时刻为止有效（毫秒） */
  expiresAtMs: number;
  exhausted: Set<string>;
}

let cache: BudgetCacheEntry | null = null;

/** 测试用：清掉进程内缓存 */
export function resetCloudBudgetCache(): void {
  cache = null;
}

/** 窗口内已用的计费秒数（billable_seconds 合计，按 started_at 归窗口） */
async function sumBillableSecondsSince(providerKind: string, since: Date): Promise<number> {
  const agg = await db('remote_browser_usage')
    .where({ provider_kind: providerKind })
    .where('started_at', '>=', since)
    .sum('billable_seconds as total')
    .first();
  return Number(agg?.total ?? 0) || 0;
}

/**
 * 当前已用完（到预算）的 provider kind 集合。
 * 只有配了 daily_budget_seconds（且 > 0）的 kind 会出现在结果里；没配预算 = 不限。
 */
export async function exhaustedKinds(now: Date = new Date()): Promise<Set<string>> {
  const nowMs = now.getTime();
  if (cache && nowMs < cache.expiresAtMs) {
    return cache.exhausted;
  }

  const exhausted = new Set<string>();
  const priced = await db('remote_provider_pricing').whereNotNull('daily_budget_seconds');
  for (const row of priced) {
    const budget = Number(row.daily_budget_seconds);
    if (!Number.isFinite(budget) || budget <= 0) {
      continue;
    }
    const kind = String(row.provider_kind);
    const dayStart = startOfQuotaDay(now, Number(row.quota_reset_hour_utc) || 0);
    const used = await sumBillableSecondsSince(kind, dayStart);
    if (used >= budget) {
      logger.info(`云端预算护栏: ${kind} 当日已用 ${used} 秒 ≥ 预算 ${budget} 秒，今日不再派发`);
      exhausted.add(kind);
    }
  }

  cache = { expiresAtMs: nowMs + BUDGET_CACHE_TTL_MS, exhausted };
  return exhausted;
}
