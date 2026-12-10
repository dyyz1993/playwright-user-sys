import { describe, expect, it } from 'vitest';
import {
  buildDailySeries,
  buildPlacementSegments,
  buildPrioritySummary,
  buildProviderRows,
  buildQuotaView,
  buildPricingPatch,
  buildReconciliationBody,
  buildTierSegments,
  endReasonLabel,
  formatCloudDuration,
  formatCloudMoney,
  formatCostDifference,
  formatQuotaResetHour,
  formatRunningDuration,
  isPricingMissing,
  minutesToSeconds,
  placementLabel,
  readByPlacement,
  resolveCloudRange,
  secondsToMinutesText,
} from '../utils';
import type { CloudOverview, CloudPricingItem, CloudPlacementStat, CloudTierStat } from '../types';

const NOW = new Date('2026-12-10T10:30:00.000Z');

const pricingItem = (overrides: Partial<CloudPricingItem> = {}): CloudPricingItem => ({
  id: 1,
  providerKind: 'cloudflare',
  displayName: 'Cloudflare Browser Run',
  currency: 'USD',
  pricePerHour: 0.09,
  billingIncrementSeconds: 1,
  freeDailySeconds: 600,
  freeMonthlySeconds: null,
  quotaResetHourUtc: 0,
  dailyBudgetSeconds: null,
  sourceUrl: null,
  notes: null,
  updatedAt: '2026-12-10T00:00:00.000Z',
  ...overrides,
});

describe('formatCloudDuration', () => {
  it('按任务口径显示：59 秒 / 1 分 05 秒 / 2 小时 03 分', () => {
    expect(formatCloudDuration(59)).toBe('59 秒');
    expect(formatCloudDuration(65)).toBe('1 分 05 秒');
    expect(formatCloudDuration(7380)).toBe('2 小时 03 分');
    expect(formatCloudDuration(3600)).toBe('1 小时 00 分');
  });

  it('非法输入显示 —', () => {
    expect(formatCloudDuration(null)).toBe('—');
    expect(formatCloudDuration(-1)).toBe('—');
    expect(formatCloudDuration(Number.NaN)).toBe('—');
  });
});

describe('formatRunningDuration', () => {
  it('在跑的会话显示已运行 N 秒（在跑）', () => {
    expect(formatRunningDuration(75)).toBe('已运行 1 分 15 秒（在跑）');
    expect(formatRunningDuration(0)).toBe('已运行 0 秒（在跑）');
    expect(formatRunningDuration(null)).toBe('已运行 0 秒（在跑）');
  });
});

describe('formatCloudMoney', () => {
  it('小额显示够用的位数，0 显示 0，符号跟币种走', () => {
    expect(formatCloudMoney(0.0175, 'USD')).toBe('$0.0175');
    expect(formatCloudMoney(0, 'USD')).toBe('0');
    expect(formatCloudMoney(1.5, 'USD')).toBe('$1.50');
    expect(formatCloudMoney(1234.567, 'CNY')).toBe('¥1,234.57');
    expect(formatCloudMoney(0.000004, 'USD')).toBe('$0.000004');
    expect(formatCloudMoney(-0.02, 'USD')).toBe('-$0.02');
    expect(formatCloudMoney(5, 'XYZ')).toBe('XYZ 5.00');
    expect(formatCloudMoney(null, 'USD')).toBe('—');
  });
});

describe('formatCostDifference', () => {
  it('差额只做减法：厂商认的 − 我们记的', () => {
    expect(formatCostDifference(0.4, 0.42, 'USD')).toBe('$0.02');
    expect(formatCostDifference(0.42, 0.4, 'USD')).toBe('-$0.02');
    expect(formatCostDifference(0.4, 0.4, 'USD')).toBe('0');
    expect(formatCostDifference(0.4, null, 'USD')).toBeNull();
  });
});

describe('分钟和秒的换算', () => {
  it('minutesToSeconds / secondsToMinutesText 互逆', () => {
    expect(minutesToSeconds('10')).toBe(600);
    expect(minutesToSeconds(0.5)).toBe(30);
    expect(minutesToSeconds('')).toBeNull();
    expect(minutesToSeconds('abc')).toBeNull();
    expect(minutesToSeconds('-1')).toBeNull();
    expect(secondsToMinutesText(600)).toBe('10');
    expect(secondsToMinutesText(90)).toBe('1.5');
    expect(secondsToMinutesText(0)).toBe('');
    expect(secondsToMinutesText(null)).toBe('');
  });
});

describe('resolveCloudRange', () => {
  it('默认与各预设换算成 UTC 日界', () => {
    expect(resolveCloudRange('7d', null, NOW)).toEqual({ from: '2026-12-04', to: '2026-12-10' });
    expect(resolveCloudRange('today', null, NOW)).toEqual({ from: '2026-12-10', to: '2026-12-10' });
    expect(resolveCloudRange('30d', null, NOW)).toEqual({ from: '2026-11-11', to: '2026-12-10' });
    expect(resolveCloudRange('month', null, NOW)).toEqual({ from: '2026-12-01', to: '2026-12-10' });
  });

  it('自定义原样使用；自定义日期不齐时回落近 7 天', () => {
    expect(resolveCloudRange('custom', { from: '2026-01-05', to: '2026-01-09' }, NOW)).toEqual({
      from: '2026-01-05',
      to: '2026-01-09',
    });
    expect(resolveCloudRange('custom', { from: '', to: '' }, NOW)).toEqual({ from: '2026-12-04', to: '2026-12-10' });
  });
});

describe('优先级条', () => {
  const tiers: CloudTierStat[] = [
    { schedulingTier: 'overflow', sessions: 3, seconds: 300, estimatedCost: 0.01 },
    { schedulingTier: 'fallback', sessions: 12, seconds: 1200, estimatedCost: 0.03 },
  ];
  const placements: CloudPlacementStat[] = [
    { placement: 'auto', sessions: 13, seconds: 1400 },
    { placement: 'cloud_only', sessions: 2, seconds: 100 },
  ];

  it('三档全画（0 也画），占比条宽度正确', () => {
    const segments = buildTierSegments(tiers);
    expect(segments.map((item) => item.key)).toEqual(['primary', 'overflow', 'fallback']);
    expect(segments.map((item) => item.percent)).toEqual([0, 20, 80]);
    expect(segments[0]?.sessions).toBe(0);
  });

  it('放置方式两段占比正确', () => {
    const segments = buildPlacementSegments(placements);
    expect(segments.map((item) => item.percent)).toEqual([13, 87]);
  });

  it('人话总结一字不差', () => {
    const summary = buildPrioritySummary(buildTierSegments(tiers), buildPlacementSegments(placements));
    expect(summary).toBe(
      '扩容档 3 个（20%）、兜底档 12 个（80%）；其中 13 个是本地满了自动落到云端的，2 个是点名要云端的'
    );
  });

  it('全零与缺失 byPlacement 的文案', () => {
    expect(buildPrioritySummary(buildTierSegments([]), [])).toBe('所选区间内没有云端会话');
    const onlyAuto = buildPrioritySummary(
      buildTierSegments(tiers),
      buildPlacementSegments([{ placement: 'auto', sessions: 15, seconds: 1500 }])
    );
    expect(onlyAuto).toBe('扩容档 3 个（20%）、兜底档 12 个（80%）；其中 15 个是本地满了自动落到云端的');
    expect(buildPrioritySummary(buildTierSegments(tiers), [])).toBe('扩容档 3 个（20%）、兜底档 12 个（80%）');
  });

  it('readByPlacement：契约缺字段时返回空数组，形状不对的条目被滤掉', () => {
    expect(
      readByPlacement({ summary: {} } as unknown as CloudOverview['summary'] & {
        byPlacement?: unknown;
      } as CloudOverview)
    ).toEqual([]);
    const overview = {
      byPlacement: [{ placement: 'auto', sessions: 1, seconds: 2 }, { bad: true }],
    } as unknown as CloudOverview;
    expect(readByPlacement(overview)).toEqual([{ placement: 'auto', sessions: 1, seconds: 2 }]);
  });
});

describe('buildQuotaView', () => {
  it('额度取每日免费额度，没有再取每日预算，都没有 = 不限', () => {
    expect(buildQuotaView(300, 600, null)).toEqual({ kind: 'ok', percent: 50, text: '已用 300 / 600 秒' });
    expect(buildQuotaView(300, null, 1000)).toEqual({ kind: 'ok', percent: 30, text: '已用 300 / 1000 秒' });
    expect(buildQuotaView(300, null, null)).toEqual({ kind: 'unlimited', text: '不限' });
  });

  it('额度为空 / 0 时不画满条；超额钳到 100 不出现负数', () => {
    expect(buildQuotaView(300, 0, null).kind).toBe('unlimited');
    expect(buildQuotaView(300, 0, 500)).toEqual({ kind: 'ok', percent: 60, text: '已用 300 / 500 秒' });
    expect(buildQuotaView(300, null, 0).kind).toBe('none');
    const over = buildQuotaView(700, 600, null);
    expect(over).toEqual({ kind: 'over', percent: 100, text: '已用 700 / 600 秒（超额）' });
  });
});

describe('provider 行与价目提示', () => {
  it('按 kind 拼接价目与统计，区间里多出的 kind 排在后面', () => {
    const rows = buildProviderRows(
      [pricingItem()],
      [
        {
          providerKind: 'hyperbrowser',
          sessions: 2,
          seconds: 100,
          estimatedCost: 0.01,
          freeQuotaSeconds: 0,
          unitPricePerHour: 0.1,
          currency: 'USD',
          billingIncrementSeconds: 1,
          freeDailySeconds: null,
          freeMonthlySeconds: null,
          dailyBudgetSeconds: null,
          todayBillableSeconds: 0,
        },
      ]
    );
    expect(rows.map((row) => row.providerKind)).toEqual(['cloudflare', 'hyperbrowser']);
    expect(rows[0]?.displayName).toBe('Cloudflare Browser Run');
    expect(rows[0]?.stat).toBeNull();
    expect(rows[1]?.pricing).toBeNull();
  });

  it('单价为 0 且没有免费额度 = 未配价目', () => {
    expect(isPricingMissing(pricingItem())).toBe(false);
    expect(isPricingMissing(pricingItem({ pricePerHour: 0, freeDailySeconds: null }))).toBe(true);
  });

  it('重置时刻与放置方式 / 结束原因文案', () => {
    expect(formatQuotaResetHour(0)).toBe('UTC 0 点重置');
    expect(placementLabel('auto')).toBe('自动兜底');
    expect(placementLabel('weird')).toBe('weird');
    expect(endReasonLabel('idle_timeout')).toBe('空闲回收');
    expect(endReasonLabel('brand_new_reason')).toBe('brand_new_reason');
    expect(endReasonLabel(null)).toBe('—');
  });
});

describe('buildDailySeries', () => {
  it('没有数据的天补 0，不跳过', () => {
    const series = buildDailySeries([{ date: '2026-12-08', sessions: 2, seconds: 60, estimatedCost: 0.01 }], {
      from: '2026-12-07',
      to: '2026-12-09',
    });
    expect(series.map((item) => item.date)).toEqual(['2026-12-07', '2026-12-08', '2026-12-09']);
    expect(series[0]?.sessions).toBe(0);
    expect(series[1]?.sessions).toBe(2);
  });

  it('区间非法时原样返回', () => {
    const daily = [{ date: '2026-12-08', sessions: 1, seconds: 1, estimatedCost: 0 }];
    expect(buildDailySeries(daily, { from: '2026-12-10', to: '2026-12-01' })).toEqual(daily);
  });
});

describe('buildPricingPatch', () => {
  it('只提交改动过的字段；字符串换算成数字；清空的额度传 null', () => {
    const current = pricingItem({ pricePerHour: 0.09, freeDailySeconds: 600, freeMonthlySeconds: null, notes: '备注' });
    const patch = buildPricingPatch(current, {
      displayName: 'Cloudflare Browser Run',
      currency: 'USD',
      pricePerHour: '0.10',
      billingIncrementSeconds: '1',
      freeDailySeconds: '',
      freeMonthlySeconds: '',
      quotaResetHourUtc: '0',
      dailyBudgetSeconds: '',
      sourceUrl: '',
      notes: '备注',
    });
    expect(patch).toEqual({ pricePerHour: 0.1, freeDailySeconds: null });
  });

  it('没有任何改动时返回空对象', () => {
    const current = pricingItem({ notes: null });
    const patch = buildPricingPatch(current, {
      displayName: current.displayName,
      currency: current.currency,
      pricePerHour: `${current.pricePerHour}`,
      billingIncrementSeconds: `${current.billingIncrementSeconds}`,
      freeDailySeconds: `${current.freeDailySeconds}`,
      freeMonthlySeconds: '',
      quotaResetHourUtc: `${current.quotaResetHourUtc}`,
      dailyBudgetSeconds: '',
      sourceUrl: '',
      notes: '',
    });
    expect(patch).toEqual({});
  });
});

describe('buildReconciliationBody', () => {
  it('数字换算；留空传 null；空备注传 null', () => {
    expect(
      buildReconciliationBody({
        period: '2026-12',
        providerKind: 'cloudflare',
        reportedSeconds: '3600',
        reportedCost: '0.42',
        note: '抄自后台',
      })
    ).toEqual({
      period: '2026-12',
      providerKind: 'cloudflare',
      reportedSeconds: 3600,
      reportedCost: 0.42,
      note: '抄自后台',
    });
    expect(
      buildReconciliationBody({
        period: '2026-12-31',
        providerKind: 'hyperbrowser',
        reportedSeconds: '',
        reportedCost: '',
        note: '',
      })
    ).toEqual({
      period: '2026-12-31',
      providerKind: 'hyperbrowser',
      reportedSeconds: null,
      reportedCost: null,
      note: null,
    });
  });
});
