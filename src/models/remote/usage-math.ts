import { toEpochMs } from '../../utils/time.js';

/**
 * 云端浏览器费用计算的纯函数（PR-2b）。
 *
 * 金额一律先换算成「微元」（百万分之一货币单位）的整数再运算，禁止浮点累加后直接展示：
 * DECIMAL 列在 MySQL 下读出来是字符串、sqlite 下是数字，这里统一归一。
 */

export const MICROS_PER_UNIT = 1_000_000;

/** 十进制定价值（DECIMAL 列读出的字符串 / 数字 / 其它）→ 微元整数；非法值按 0 处理 */
export function toMicros(value: unknown): number {
  const n = typeof value === 'string' ? Number(value) : typeof value === 'number' ? value : NaN;
  if (!Number.isFinite(n) || n <= 0) {
    return 0;
  }
  return Math.round(n * MICROS_PER_UNIT);
}

/** 微元整数 → 定点数值（保留 6 位小数精度），写库 / 响应都用它 */
export function fromMicros(micros: number): number {
  if (!Number.isFinite(micros) || micros <= 0) {
    return 0;
  }
  return Math.round(micros) / MICROS_PER_UNIT;
}

/**
 * 计费秒数：duration 按粒度向上取整（厂商口径）。粒度非法按 1 秒；
 * duration 不是有限正数按 0（运行时长记的是整秒，负数重置为 0）。
 */
export function ceilToIncrement(durationSeconds: number, incrementSeconds: number): number {
  const duration = Number.isFinite(durationSeconds) && durationSeconds > 0 ? Math.floor(durationSeconds) : 0;
  const increment = Number.isFinite(incrementSeconds) && incrementSeconds >= 1 ? Math.floor(incrementSeconds) : 1;
  return Math.ceil(duration / increment) * increment;
}

/** 若干秒在给定单价（微元 / 小时）下的费用（微元）；单价为 0（免费档 / 未配置价目）费用为 0 */
export function costMicrosForSeconds(seconds: number, pricePerHourMicros: number): number {
  if (!Number.isFinite(seconds) || seconds <= 0 || !Number.isFinite(pricePerHourMicros) || pricePerHourMicros <= 0) {
    return 0;
  }
  return Math.round((seconds * pricePerHourMicros) / 3600);
}

/**
 * 当日免费额度的窗口起点：UTC 当日 + 重置时刻（quota_reset_hour_utc）。
 * Cloudflare 每天 UTC 零点重置（resetHour = 0）：now 还没到今天的零点就是昨天零点起算。
 */
export function startOfQuotaDay(now: Date, resetHourUtc: number): Date {
  const hour = Number.isInteger(resetHourUtc) && resetHourUtc >= 0 && resetHourUtc <= 23 ? resetHourUtc : 0;
  const todayAtReset = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate(), hour, 0, 0, 0);
  return new Date(todayAtReset > now.getTime() ? todayAtReset - 24 * 3600 * 1000 : todayAtReset);
}

/** 当月免费额度的窗口起点：UTC 月初 */
export function startOfUtcMonth(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
}

export interface FreeQuotaRemaining {
  /** 当日剩余免费秒数；价目没配当日额度时为 0 */
  daily: number;
  /** 当月剩余免费秒数；价目没配当月额度时为 0 */
  monthly: number;
}

export interface FreeQuotaSplit {
  /** 本次从当日额度抵扣的秒数 */
  dailyUsed: number;
  /** 本次从当月额度抵扣的秒数 */
  monthlyUsed: number;
  /** 抵扣后仍要计费的秒数 */
  chargedSeconds: number;
}

/** 免费额度按时间顺序抵扣：先当日、再当月，不够时只抵一部分 */
export function splitFreeQuota(billableSeconds: number, remaining: FreeQuotaRemaining): FreeQuotaSplit {
  const billable = Number.isFinite(billableSeconds) && billableSeconds > 0 ? Math.floor(billableSeconds) : 0;
  const dailyCap = Number.isFinite(remaining.daily) && remaining.daily > 0 ? Math.floor(remaining.daily) : 0;
  const monthlyCap = Number.isFinite(remaining.monthly) && remaining.monthly > 0 ? Math.floor(remaining.monthly) : 0;

  const dailyUsed = Math.min(dailyCap, billable);
  const monthlyUsed = Math.min(monthlyCap, billable - dailyUsed);
  return { dailyUsed, monthlyUsed, chargedSeconds: billable - dailyUsed - monthlyUsed };
}

/**
 * 结算一条流水时累加的运行时长：
 * `ended − 段起点` 的整秒（负数按 0）；若该行此前结过一次、后被保活重连重新打开，
 * previousSeconds 是上一段已结的合计，多段墙钟在这里相加。
 */
export function accumulateDuration(
  endedAt: Date,
  segmentStartedAt: unknown,
  previousSeconds: number
): { segmentSeconds: number; durationSeconds: number } {
  const endedMs = endedAt.getTime();
  const segmentStartMs = toEpochMs(segmentStartedAt);
  const segmentSeconds =
    segmentStartMs === null || !Number.isFinite(endedMs)
      ? 0
      : Math.max(0, Math.floor((endedMs - segmentStartMs) / 1000));
  const previous = Number.isFinite(previousSeconds) && previousSeconds > 0 ? Math.floor(previousSeconds) : 0;
  return { segmentSeconds, durationSeconds: previous + segmentSeconds };
}
