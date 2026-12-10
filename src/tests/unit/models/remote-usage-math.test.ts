/**
 * 云端浏览器费用计算的纯函数单测（PR-2b）
 *
 * 覆盖任务说明 §3 要求的口径：粒度取整、免费额度先当日后当月、UTC 零点跨日窗口、
 * 单价为 0 / 非法值、金额的微元换算。
 */
import { describe, it, expect } from 'vitest';
import {
  ceilToIncrement,
  costMicrosForSeconds,
  fromMicros,
  splitFreeQuota,
  startOfQuotaDay,
  startOfUtcMonth,
  toMicros,
  accumulateDuration,
} from '../../../models/remote/usage-math.js';
import { parseRemoteStartedAt, resolveProviderKind } from '../../../models/remote/remote-usage.model.js';

describe('ceilToIncrement（按粒度向上取整）', () => {
  it('粒度 1 秒：计费秒数 = 运行秒数', () => {
    expect(ceilToIncrement(0, 1)).toBe(0);
    expect(ceilToIncrement(1, 1)).toBe(1);
    expect(ceilToIncrement(37, 1)).toBe(37);
  });

  it('粒度 60 秒：不足一分钟按一分钟（browser-use 口径）', () => {
    expect(ceilToIncrement(1, 60)).toBe(60);
    expect(ceilToIncrement(59, 60)).toBe(60);
    expect(ceilToIncrement(60, 60)).toBe(60);
    expect(ceilToIncrement(61, 60)).toBe(120);
  });

  it('粒度 30 秒（browserless unit 口径）', () => {
    expect(ceilToIncrement(15, 30)).toBe(30);
    expect(ceilToIncrement(30, 30)).toBe(30);
    expect(ceilToIncrement(45, 30)).toBe(60);
  });

  it('负数 / 非法输入重置为 0；非法粒度按 1 秒', () => {
    expect(ceilToIncrement(-5, 1)).toBe(0);
    expect(ceilToIncrement(Number.NaN, 1)).toBe(0);
    expect(ceilToIncrement(10, Number.NaN)).toBe(10);
    expect(ceilToIncrement(10, 0)).toBe(10);
    expect(ceilToIncrement(10.9, 1)).toBe(10);
  });
});

describe('金额的微元换算', () => {
  it('toMicros：DECIMAL 列的字符串 / 数字都归一成整数微元', () => {
    expect(toMicros('0.09')).toBe(90000);
    expect(toMicros(0.1)).toBe(100000);
    expect(toMicros('12.000001')).toBe(12000001);
    expect(toMicros('')).toBe(0);
    expect(toMicros('abc')).toBe(0);
    expect(toMicros(-1)).toBe(0);
    expect(toMicros(null)).toBe(0);
  });

  it('fromMicros：回到定点数，往返无损', () => {
    expect(fromMicros(90000)).toBe(0.09);
    expect(fromMicros(toMicros('0.06'))).toBe(0.06);
    expect(fromMicros(0)).toBe(0);
  });

  it('costMicrosForSeconds：billable ÷ 3600 × 单价（微元运算不丢精度）', () => {
    // 手算：37 秒 × $0.10/小时 = 37 × 100000 / 3600 ≈ 1027.78 → 1028 微元 ≈ $0.001028
    expect(costMicrosForSeconds(37, toMicros('0.10'))).toBe(1028);
    // 15 秒 × $0.10 = 417 微元（Hyperbrowser 实测 0.42 credits ≈ $0.00042 的量级口径）
    expect(costMicrosForSeconds(15, toMicros('0.10'))).toBe(417);
    // 一小时整：$0.09
    expect(costMicrosForSeconds(3600, toMicros('0.09'))).toBe(90000);
    // 单价为 0：免费
    expect(costMicrosForSeconds(3600, 0)).toBe(0);
    expect(costMicrosForSeconds(0, 90000)).toBe(0);
  });
});

describe('免费额度按顺序抵扣（splitFreeQuota）', () => {
  it('先当日、再当月：两边都够时只动当日', () => {
    const split = splitFreeQuota(100, { daily: 600, monthly: 180000 });
    expect(split).toEqual({ dailyUsed: 100, monthlyUsed: 0, chargedSeconds: 0 });
  });

  it('当日不够时只抵一部分，剩余落到当月', () => {
    // 手算：billable 700 秒，当日剩 600 → 当日 600 + 当月 100，全免
    expect(splitFreeQuota(700, { daily: 600, monthly: 180000 })).toEqual({
      dailyUsed: 600,
      monthlyUsed: 100,
      chargedSeconds: 0,
    });
  });

  it('两边都不够时只抵一部分，差额计费', () => {
    // 手算：billable 1000 秒，当日剩 100、当月剩 200 → 免 300，计费 700
    expect(splitFreeQuota(1000, { daily: 100, monthly: 200 })).toEqual({
      dailyUsed: 100,
      monthlyUsed: 200,
      chargedSeconds: 700,
    });
  });

  it('没有当日额度（NULL 价目）时全走当月；两个都没有全计费', () => {
    expect(splitFreeQuota(50, { daily: 0, monthly: 100 })).toEqual({
      dailyUsed: 0,
      monthlyUsed: 50,
      chargedSeconds: 0,
    });
    expect(splitFreeQuota(50, { daily: 0, monthly: 0 })).toEqual({
      dailyUsed: 0,
      monthlyUsed: 0,
      chargedSeconds: 50,
    });
  });
});

describe('额度窗口（quota_reset_hour_utc = 0，UTC 零点）', () => {
  it('UTC 白天的当日窗口从当天零点起', () => {
    const now = new Date('2026-12-10T13:30:00.000Z');
    expect(startOfQuotaDay(now, 0).toISOString()).toBe('2026-12-10T00:00:00.000Z');
  });

  it('跨 UTC 零点：零点后 1 秒的当日窗口是新的一天（昨天用完的额度已释放）', () => {
    const now = new Date('2026-12-11T00:00:01.000Z');
    expect(startOfQuotaDay(now, 0).toISOString()).toBe('2026-12-11T00:00:00.000Z');
    // 零点前 1 秒还属于昨天
    const before = new Date('2026-12-10T23:59:59.000Z');
    expect(startOfQuotaDay(before, 0).toISOString()).toBe('2026-12-10T00:00:00.000Z');
  });

  it('重置时刻非 0 时窗口跟着挪（quota_reset_hour_utc = 8）', () => {
    const now = new Date('2026-12-10T07:00:00.000Z');
    // 还没到今天 8 点：窗口从昨天 8 点起算
    expect(startOfQuotaDay(now, 8).toISOString()).toBe('2026-12-09T08:00:00.000Z');
    const after = new Date('2026-12-10T09:00:00.000Z');
    expect(startOfQuotaDay(after, 8).toISOString()).toBe('2026-12-10T08:00:00.000Z');
  });

  it('当月窗口 = UTC 月初', () => {
    expect(startOfUtcMonth(new Date('2026-12-10T13:00:00.000Z')).toISOString()).toBe('2026-12-01T00:00:00.000Z');
  });
});

describe('多段墙钟合计（accumulateDuration）', () => {
  it('单段：ended − 段起点，负数按 0', () => {
    const started = new Date('2026-12-10T00:00:00.000Z');
    const ended = new Date('2026-12-10T00:01:05.000Z');
    expect(accumulateDuration(ended, started, 0)).toEqual({ segmentSeconds: 65, durationSeconds: 65 });
    expect(accumulateDuration(started, ended, 0)).toEqual({ segmentSeconds: 0, durationSeconds: 0 });
  });

  it('断开 → 保活重连 → 再结束：两段墙钟相加', () => {
    // 第一段 12 秒已结；重连后段起点拨到重连时刻，第二段 35 − 29 = 6 秒 → 合计 18 秒
    const reconnectAt = new Date('2026-12-10T00:00:29.000Z');
    const ended = new Date('2026-12-10T00:00:35.000Z');
    expect(accumulateDuration(ended, reconnectAt, 12)).toEqual({ segmentSeconds: 6, durationSeconds: 18 });
  });

  it('段起点形态是字符串 / Date 都认', () => {
    const ended = new Date('2026-12-10T00:00:10.000Z');
    expect(accumulateDuration(ended, '2026-12-10T00:00:00.000Z', 0).segmentSeconds).toBe(10);
    expect(accumulateDuration(ended, new Date('2026-12-10T00:00:00.000Z'), 0).segmentSeconds).toBe(10);
    expect(accumulateDuration(ended, 'not-a-date', 0).segmentSeconds).toBe(0);
  });
});

describe('remote_started_at_ms 的解析（proto-loader longs: String）', () => {
  it('十进制字符串 / 数字 → Date；0 / 非法值当没有', () => {
    expect(parseRemoteStartedAt('1760000000000')?.toISOString()).toBe(new Date(1760000000000).toISOString());
    expect(parseRemoteStartedAt(1760000000000)?.toISOString()).toBe(new Date(1760000000000).toISOString());
    // 本地会话 / 旧机器端的默认值 '0'
    expect(parseRemoteStartedAt('0')).toBeNull();
    expect(parseRemoteStartedAt(0)).toBeNull();
    expect(parseRemoteStartedAt(undefined)).toBeNull();
    expect(parseRemoteStartedAt('abc')).toBeNull();
    expect(parseRemoteStartedAt('-5')).toBeNull();
  });
});

describe('provider kind 的解析（机器自报列表）', () => {
  const providers = [
    { name: 'cf-free', kind: 'cloudflare', maxConcurrent: 3 },
    { name: 'hb', kind: 'hyperbrowser', maxConcurrent: 1 },
  ];

  it('按 name 找到 kind；找不到 / 列表为空返回 null（落库记 unknown）', () => {
    expect(resolveProviderKind(providers, 'cf-free')).toBe('cloudflare');
    expect(resolveProviderKind(providers, 'nope')).toBeNull();
    expect(resolveProviderKind(null, 'cf-free')).toBeNull();
    expect(resolveProviderKind([], 'cf-free')).toBeNull();
  });
});
