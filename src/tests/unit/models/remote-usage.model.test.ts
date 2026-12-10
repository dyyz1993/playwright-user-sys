/**
 * 云端用量流水模型的单测（PR-2b，DB 级、真实 sqlite）
 *
 * 覆盖任务说明 §3：开 / 关 / 重开的幂等、价目快照定格、免费额度按当日 → 当月抵扣、
 * 「断开 → 保活重连 → 再结束」的多段墙钟合计。
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { RemoteUsageModel } from '../../../models/remote/remote-usage.model.js';
import { RemotePricingModel } from '../../../models/remote/remote-pricing.model.js';
import { clearAllTables } from '../../helpers/database.js';
import type { RemoteProviderDescriptor } from '../../../shared/types/index.js';

const PROVIDERS: RemoteProviderDescriptor[] = [
  { name: 'cf-free', kind: 'cloudflare', maxConcurrent: 3 },
  { name: 'hb', kind: 'hyperbrowser', maxConcurrent: 1 },
];

/** 厂商创建时刻：2026-12-11T00:00:00Z */
const STARTED_MS = Date.UTC(2026, 11, 11);

/** 开一条流水的公共参数（kind=cloudflare：$0.09/小时、粒度 1 秒、当日免费 600 秒、UTC 零点重置） */
function openParams(overrides: Partial<Parameters<typeof RemoteUsageModel.openForSession>[0]> = {}) {
  return {
    sessionId: 'usage-s1',
    userId: 1,
    machineId: 'gateway-1',
    remoteProviders: PROVIDERS,
    schedulingTier: 'fallback',
    providerName: 'cf-free',
    providerSessionId: 'provider-session-1',
    remoteStartedAtMs: STARTED_MS,
    cloudRequested: false,
    ...overrides,
  };
}

async function usageRow(sessionId: string) {
  return db('remote_browser_usage').where({ session_id: sessionId }).first();
}

describe('RemoteUsageModel', () => {
  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();
    await RemotePricingModel.seedDefaults(db);
  });

  it('开记录：provider / kind / 档位 / 放置意图 / 价目快照都落对', async () => {
    await RemoteUsageModel.openForSession(openParams({ cloudRequested: true }));

    const row = await usageRow('usage-s1');
    expect(row).toBeTruthy();
    expect(row.provider).toBe('cf-free');
    expect(row.provider_kind).toBe('cloudflare');
    expect(row.scheduling_tier).toBe('fallback');
    expect(row.placement).toBe('cloud_only');
    expect(row.ended_at).toBeNull();
    // 价目快照（cloudflare：$0.09/小时、1 秒粒度、当日免费 600 秒、UTC 零点重置）
    expect(Number(row.unit_price_per_hour)).toBe(0.09);
    expect(row.currency).toBe('USD');
    expect(Number(row.billing_increment_seconds)).toBe(1);
    expect(Number(row.free_daily_seconds)).toBe(600);
    expect(row.free_monthly_seconds).toBeNull();
    expect(Number(row.quota_reset_hour_utc)).toBe(0);
    // started_at 用机器端上报的厂商创建时刻
    expect(new Date(row.started_at).toISOString()).toBe('2026-12-11T00:00:00.000Z');
    expect(new Date(row.segment_started_at).toISOString()).toBe('2026-12-11T00:00:00.000Z');
  });

  it('开记录只对云端会话：provider 名为空不开；kind 未知记 unknown（价目按 0）', async () => {
    expect(await RemoteUsageModel.openForSession(openParams({ providerName: null }))).toBe(false);
    expect(await usageRow('usage-s1')).toBeUndefined();

    await RemoteUsageModel.openForSession(openParams({ providerName: 'ghost', sessionId: 'usage-unknown' }));
    const row = await usageRow('usage-unknown');
    expect(row.provider_kind).toBe('unknown');
    expect(Number(row.unit_price_per_hour)).toBe(0);
    expect(row.pricing_id).toBeNull();
  });

  it('关记录：时长 = 厂商创建时刻到结束的墙钟；费用按粒度取整、免费额度先当日抵扣', async () => {
    await RemoteUsageModel.openForSession(openParams());
    // 跑 700 秒：billable 700；当日免费 600 全抵，计费 100 秒 × $0.09/小时 = 0.0025（100×90000/3600 = 2500 微元）
    const endedAt = new Date(STARTED_MS + 700 * 1000);
    expect(await RemoteUsageModel.settleForSession('usage-s1', 'released', { now: endedAt })).toBe(true);

    const row = await usageRow('usage-s1');
    expect(Number(row.duration_seconds)).toBe(700);
    expect(Number(row.billable_seconds)).toBe(700);
    expect(row.end_reason).toBe('released');
    expect(Number(row.free_daily_used_seconds)).toBe(600);
    expect(Number(row.free_monthly_used_seconds)).toBe(0);
    expect(Number(row.free_quota_seconds)).toBe(600);
    expect(Number(row.estimated_cost)).toBe((700 * 90000) / 3600 / 1e6);
    expect(Number(row.charged_cost)).toBe((100 * 90000) / 3600 / 1e6);
  });

  it('关记录幂等：关两次只结一次（第二次返回 false，字段不再变）', async () => {
    await RemoteUsageModel.openForSession(openParams());
    const first = new Date(STARTED_MS + 100 * 1000);
    expect(await RemoteUsageModel.settleForSession('usage-s1', 'disconnected', { now: first })).toBe(true);
    const second = new Date(STARTED_MS + 999 * 1000);
    expect(await RemoteUsageModel.settleForSession('usage-s1', 'released', { now: second })).toBe(false);

    const row = await usageRow('usage-s1');
    expect(Number(row.duration_seconds)).toBe(100);
    expect(row.end_reason).toBe('disconnected');
    expect(new Date(row.ended_at).toISOString()).toBe(first.toISOString());
  });

  it('没有流水的会话（本地）关记录自然跳过', async () => {
    expect(await RemoteUsageModel.settleForSession('no-such-session', 'released')).toBe(false);
  });

  it('断开 → 保活期内重连 → 再结束：重开 + 两段墙钟合计', async () => {
    const startedMs = STARTED_MS;
    await RemoteUsageModel.openForSession(openParams({ remoteStartedAtMs: startedMs }));

    // 第一段：12 秒后断开（时长记 12 秒）
    const disconnectAt = new Date(startedMs + 12 * 1000);
    expect(await RemoteUsageModel.settleForSession('usage-s1', 'disconnected', { now: disconnectAt })).toBe(true);
    expect(Number((await usageRow('usage-s1')).duration_seconds)).toBe(12);

    // 保活期内重连：重开（ended_at 清空、段起点拨到重连时刻），还是同一条流水
    const reconnectAt = new Date(startedMs + 29 * 1000);
    expect(await RemoteUsageModel.reopenForSession('usage-s1', reconnectAt)).toBe(true);
    const reopened = await usageRow('usage-s1');
    expect(reopened.ended_at).toBeNull();
    expect(reopened.end_reason).toBeNull();
    expect(new Date(reopened.segment_started_at).toISOString()).toBe(reconnectAt.toISOString());
    // 已结的时长保留
    expect(Number(reopened.duration_seconds)).toBe(12);

    // 第二段：35 秒再断开 → 合计 12 + 6 = 18 秒
    const endAt = new Date(startedMs + 35 * 1000);
    expect(await RemoteUsageModel.settleForSession('usage-s1', 'released', { now: endAt })).toBe(true);
    const row = await usageRow('usage-s1');
    expect(Number(row.duration_seconds)).toBe(18);
    expect(row.end_reason).toBe('released');
    // 只有一条流水
    const all = await db('remote_browser_usage').where({ session_id: 'usage-s1' });
    expect(all).toHaveLength(1);
  });

  it('没有已结流水时重开不动（幂等）', async () => {
    await RemoteUsageModel.openForSession(openParams());
    expect(await RemoteUsageModel.reopenForSession('usage-s1')).toBe(false);
    const row = await usageRow('usage-s1');
    expect(row.ended_at).toBeNull();
  });

  it('价目快照定格：开记录后改价，老流水的单价 / 粒度 / 免费额度不变', async () => {
    await RemoteUsageModel.openForSession(openParams());
    await RemotePricingModel.upsert(
      'cloudflare',
      { pricePerHour: 9, billingIncrementSeconds: 60, freeDailySeconds: null, quotaResetHourUtc: 8 },
      1
    );

    const endedAt = new Date(STARTED_MS + 30 * 1000);
    await RemoteUsageModel.settleForSession('usage-s1', 'released', { now: endedAt });

    const row = await usageRow('usage-s1');
    expect(Number(row.unit_price_per_hour)).toBe(0.09);
    expect(Number(row.billing_increment_seconds)).toBe(1);
    expect(Number(row.free_daily_seconds)).toBe(600);
    // 30 秒全免（快照里当日免费 600 秒），与新价目无关
    expect(Number(row.free_quota_seconds)).toBe(30);
    expect(Number(row.charged_cost)).toBe(0);
  });

  it('免费额度先当日后当月；当日 / 当月已在别的会话里用掉的部分不重复抵', async () => {
    // 当日免费额度 600 秒先被另一个会话用掉 550 秒
    await RemoteUsageModel.openForSession(openParams({ sessionId: 'usage-earlier' }));
    await RemoteUsageModel.settleForSession('usage-earlier', 'released', {
      now: new Date(STARTED_MS + 550 * 1000),
    });

    // 本会话跑 700 秒：当日只剩 50 秒可抵，计费 650 秒
    await RemoteUsageModel.openForSession(openParams({ sessionId: 'usage-later' }));
    await RemoteUsageModel.settleForSession('usage-later', 'released', {
      now: new Date(STARTED_MS + 700 * 1000),
    });

    const row = await usageRow('usage-later');
    expect(Number(row.free_daily_used_seconds)).toBe(50);
    expect(Number(row.free_monthly_used_seconds)).toBe(0);
    expect(Number(row.charged_cost)).toBe((650 * 90000) / 3600 / 1e6);
  });

  it('粒度 60 秒（browser-use）：35 秒按 60 秒计费', async () => {
    await RemoteUsageModel.openForSession(
      openParams({
        sessionId: 'usage-minute',
        providerName: 'bu',
        remoteProviders: [{ name: 'bu', kind: 'browser-use', maxConcurrent: 1 }],
      })
    );
    await RemoteUsageModel.settleForSession('usage-minute', 'released', {
      now: new Date(STARTED_MS + 35 * 1000),
    });

    const row = await usageRow('usage-minute');
    expect(Number(row.duration_seconds)).toBe(35);
    expect(Number(row.billable_seconds)).toBe(60);
    expect(Number(row.estimated_cost)).toBe((60 * 60000) / 3600 / 1e6);
    // browser-use 没配免费额度：全额计费
    expect(Number(row.charged_cost)).toBe(Number(row.estimated_cost));
  });

  it('unknown kind / 单价 0：时长照记，费用为 0', async () => {
    await RemoteUsageModel.openForSession(openParams({ sessionId: 'usage-zero', providerName: 'ghost' }));
    await RemoteUsageModel.settleForSession('usage-zero', 'released', {
      now: new Date(STARTED_MS + 42 * 1000),
    });
    const row = await usageRow('usage-zero');
    expect(Number(row.duration_seconds)).toBe(42);
    expect(Number(row.billable_seconds)).toBe(42);
    expect(Number(row.estimated_cost)).toBe(0);
    expect(Number(row.charged_cost)).toBe(0);
    expect(Number(row.free_quota_seconds)).toBe(0);
  });
});
