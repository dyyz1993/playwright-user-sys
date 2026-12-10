/**
 * 云端预算护栏的单测（PR-2b）
 *
 * - exhaustedKinds：当日 billable_seconds 合计到预算的 kind 进集合；缓存 10 秒（注入时钟验证）
 * - MachineModel.findAvailable：所有 provider 的 kind 都用完的云端网关被当作已满剔除；
 *   还有一家没用的保留；本地机器不受影响
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { MachineModel } from '../../../models/machine.model.js';
import { clearAllTables } from '../../helpers/database.js';
import { exhaustedKinds, resetCloudBudgetCache, BUDGET_CACHE_TTL_MS } from '../../../services/cloud-budget.service.js';

vi.mock('../../../services/machine-grpc/index.js', () => ({
  connectionManager: {
    getAllConnectedMachines: vi.fn(() => []),
  },
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../../services/memory-store.service.js', () => ({
  memoryStore: { getMachine: vi.fn() },
}));

vi.mock('../../../services/machine-heartbeat-tracker.service.js', () => ({
  getLastHeartbeatAt: vi.fn(),
  getLastActiveSessionIds: vi.fn(),
}));

const breakerMock = vi.hoisted(() => ({
  trippedIds: [] as string[],
  remainingMs: {} as Record<string, number>,
}));

vi.mock('../../../services/machine-circuit-breaker.service.js', () => ({
  machineBreaker: {
    getTrippedMachineIds: vi.fn(() => breakerMock.trippedIds),
    getCooldownRemainingMs: vi.fn((machineId: string) => breakerMock.remainingMs[machineId] ?? 0),
  },
}));

vi.mock('../../../services/capacity-stats.service.js', () => ({
  recordOverloadOutcome: vi.fn(),
}));

/** 当日窗口的起点（UTC 零点）；用量行都落在这天之内 */
const NOW = new Date('2026-12-10T12:00:00.000Z');
const DAY_START_MS = Date.UTC(2026, 11, 10);

async function seedPricing(kind: string, budget: number | null): Promise<void> {
  await db('remote_provider_pricing').insert({
    provider_kind: kind,
    display_name: kind,
    currency: 'USD',
    price_per_hour: 0.1,
    billing_increment_seconds: 1,
    quota_reset_hour_utc: 0,
    daily_budget_seconds: budget,
    created_at: new Date(),
    updated_at: new Date(),
  });
}

async function seedUsage(kind: string, billableSeconds: number, startedAt: Date): Promise<void> {
  await db('remote_browser_usage').insert({
    session_id: `usage-${kind}-${Math.random().toString(36).slice(2, 8)}`,
    user_id: 1,
    machine_id: 'gateway-1',
    provider: 'p1',
    provider_kind: kind,
    scheduling_tier: 'fallback',
    placement: 'auto',
    started_at: startedAt,
    segment_started_at: startedAt,
    ended_at: startedAt,
    duration_seconds: billableSeconds,
    end_reason: 'released',
    unit_price_per_hour: 0.1,
    currency: 'USD',
    billing_increment_seconds: 1,
    quota_reset_hour_utc: 0,
    billable_seconds: billableSeconds,
    estimated_cost: 0,
    charged_cost: 0,
    created_at: startedAt,
    updated_at: startedAt,
  });
}

/** 一条还在跑的流水：未结（ended_at 为空），billable_seconds 是 0，段起点在 segmentStartedAt 时刻 */
async function seedOpenUsage(kind: string, segmentStartedAt: Date, incrementSeconds = 1): Promise<string> {
  const sessionId = `open-${kind}-${Math.random().toString(36).slice(2, 8)}`;
  await db('remote_browser_usage').insert({
    session_id: sessionId,
    user_id: 1,
    machine_id: 'gateway-1',
    provider: 'p1',
    provider_kind: kind,
    scheduling_tier: 'fallback',
    placement: 'auto',
    started_at: segmentStartedAt,
    segment_started_at: segmentStartedAt,
    ended_at: null,
    duration_seconds: 0,
    end_reason: null,
    unit_price_per_hour: 0.1,
    currency: 'USD',
    billing_increment_seconds: incrementSeconds,
    quota_reset_hour_utc: 0,
    billable_seconds: 0,
    estimated_cost: 0,
    charged_cost: 0,
    created_at: segmentStartedAt,
    updated_at: segmentStartedAt,
  });
  return sessionId;
}

async function seedGateway(
  id: string,
  providers: Array<{ name: string; kind: string; maxConcurrent: number }>,
  opts: { backendType?: 'local' | 'remote'; tier?: string } = {}
): Promise<void> {
  await db('machines').insert({
    id,
    hostname: `host-${id}`,
    ip: '127.0.0.1',
    instance_count: 0,
    max_instances: 10,
    backend_type: opts.backendType ?? 'remote',
    scheduling_tier: opts.tier ?? 'fallback',
    remote_providers: JSON.stringify(providers),
    status: 'online',
    last_seen: new Date(),
    created_at: new Date(),
    updated_at: new Date(),
  });
}

async function connected(ids: string[]): Promise<void> {
  const grpcModule = await import('../../../services/machine-grpc/index.js');
  vi.mocked(grpcModule.connectionManager.getAllConnectedMachines).mockReturnValue(ids);
}

describe('exhaustedKinds', () => {
  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();
    resetCloudBudgetCache();
    breakerMock.trippedIds = [];
  });

  it('当日用量到预算的 kind 进集合；没到的 / 没配预算的不进', async () => {
    await seedPricing('cloudflare', 600);
    await seedPricing('hyperbrowser', 600);
    await seedPricing('kernel', null);
    await seedUsage('cloudflare', 600, new Date(DAY_START_MS + 3600 * 1000));
    await seedUsage('hyperbrowser', 599, new Date(DAY_START_MS + 3600 * 1000));

    const exhausted = await exhaustedKinds(NOW);
    expect(exhausted.has('cloudflare')).toBe(true);
    expect(exhausted.has('hyperbrowser')).toBe(false);
    expect(exhausted.has('kernel')).toBe(false);
  });

  it('昨天（UTC 零点前）的用量不算今天：到预算的 kind 零点后恢复', async () => {
    await seedPricing('cloudflare', 600);
    // 昨天 23:59:59 用了 6000 秒
    await seedUsage('cloudflare', 6000, new Date(DAY_START_MS - 1000));

    // 昨天 23 点还在预算内（那一天已用 6000 ≥ 600 → 用完）
    const yesterday = new Date(DAY_START_MS - 3600 * 1000);
    expect((await exhaustedKinds(yesterday)).has('cloudflare')).toBe(true);

    // UTC 零点后恢复
    resetCloudBudgetCache();
    expect((await exhaustedKinds(NOW)).has('cloudflare')).toBe(false);
  });

  it('缓存 10 秒：同一时钟窗口内不重复汇总，改库不生效；过期后生效', async () => {
    await seedPricing('cloudflare', 600);
    const t0 = new Date('2026-12-10T12:00:00.000Z');
    expect((await exhaustedKinds(t0)).has('cloudflare')).toBe(false);

    // 5 秒后（缓存期内）：库里用量已经到预算，但拿的还是缓存
    await seedUsage('cloudflare', 1000, new Date(DAY_START_MS + 1000));
    const t5 = new Date(t0.getTime() + 5000);
    expect((await exhaustedKinds(t5)).has('cloudflare')).toBe(false);

    // 超过 10 秒：缓存过期，重新汇总
    const t11 = new Date(t0.getTime() + BUDGET_CACHE_TTL_MS + 1000);
    expect((await exhaustedKinds(t11)).has('cloudflare')).toBe(true);
  });

  it('评审 2：在跑的会话也算当日用量——未结流水按段内运行秒数（按粒度向上取整）计入', async () => {
    // 预算 540 秒（9 分钟）：一条还在跑 9 分钟的流水就该把这家拦住，不能等它结束后才生效
    await seedPricing('cloudflare', 540);
    await seedOpenUsage('cloudflare', new Date(NOW.getTime() - 540 * 1000));

    const exhausted = await exhaustedKinds(NOW);
    expect(exhausted.has('cloudflare')).toBe(true);
  });

  it('评审 2：在跑的流水结算后数字不变——结算前后当日已用一致（不因结算跳变）', async () => {
    await seedPricing('cloudflare', 540);
    const segmentStart = new Date(NOW.getTime() - 540 * 1000);
    const sessionId = await seedOpenUsage('cloudflare', segmentStart);
    expect((await exhaustedKinds(NOW)).has('cloudflare')).toBe(true);

    // 结算：ended = 段起点 + 540 秒（还在今天），billable = ceil(540/1) = 540
    await db('remote_browser_usage')
      .where({ session_id: sessionId })
      .whereNull('ended_at')
      .update({
        ended_at: new Date(segmentStart.getTime() + 540 * 1000),
        duration_seconds: 540,
        billable_seconds: 540,
        end_reason: 'released',
      });
    resetCloudBudgetCache();
    expect((await exhaustedKinds(NOW)).has('cloudflare')).toBe(true);
  });
});

describe('findAvailable 的预算剔除', () => {
  const findOptions = { cpuThreshold: 85, memoryThreshold: 90, now: NOW.getTime(), maxMetricAgeMs: 90000 };

  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();
    resetCloudBudgetCache();
    breakerMock.trippedIds = [];
    const tracker = await import('../../../services/machine-heartbeat-tracker.service.js');
    vi.mocked(tracker.getLastHeartbeatAt).mockReturnValue(NOW.getTime());
  });

  it('所有 provider 的 kind 都到预算的网关被剔除（backend: remote）', async () => {
    await seedPricing('cloudflare', 600);
    await seedUsage('cloudflare', 600, new Date(DAY_START_MS + 1000));
    await connected(['gateway-1']);
    await seedGateway('gateway-1', [{ name: 'cf-free', kind: 'cloudflare', maxConcurrent: 3 }]);

    expect(await MachineModel.findAvailable({ ...findOptions, backend: 'remote' })).toBeNull();
  });

  it('还有一家没到预算的网关保留；provider 列表为空的网关不拦', async () => {
    await seedPricing('cloudflare', 600);
    await seedUsage('cloudflare', 600, new Date(DAY_START_MS + 1000));
    await connected(['gateway-1', 'gateway-2']);

    await seedGateway('gateway-1', [{ name: 'cf-free', kind: 'cloudflare', maxConcurrent: 3 }]);
    // 这台的自报列表里 cloudflare 之外还有 kernel（没配预算 = 不限）
    await seedGateway('gateway-2', [
      { name: 'cf-free', kind: 'cloudflare', maxConcurrent: 3 },
      { name: 'k', kind: 'kernel', maxConcurrent: 1 },
    ]);

    const picked = await MachineModel.findAvailable({ ...findOptions, backend: 'remote' });
    expect(picked?.id).toBe('gateway-2');
  });

  it('本地机器不受预算影响（backend 默认 local 时根本不查预算）', async () => {
    await seedPricing('cloudflare', 600);
    await seedUsage('cloudflare', 600, new Date(DAY_START_MS + 1000));
    await connected(['machine-a']);
    await seedGateway('machine-a', [{ name: 'x', kind: 'cloudflare', maxConcurrent: 1 }], {
      backendType: 'local',
      tier: 'primary',
    });

    const picked = await MachineModel.findAvailable({ ...findOptions });
    expect(picked?.id).toBe('machine-a');
  });

  it("backend: 'any' 时本地机器可用、预算用完的网关被剔除", async () => {
    await seedPricing('cloudflare', 600);
    await seedUsage('cloudflare', 600, new Date(DAY_START_MS + 1000));
    await connected(['machine-a', 'gateway-1']);
    await seedGateway('machine-a', [{ name: 'x', kind: 'cloudflare', maxConcurrent: 1 }], {
      backendType: 'local',
      tier: 'primary',
    });
    await seedGateway('gateway-1', [{ name: 'cf-free', kind: 'cloudflare', maxConcurrent: 3 }]);

    const picked = await MachineModel.findAvailable({
      ...findOptions,
      backend: 'any',
      tiers: ['primary', 'overflow', 'fallback'],
    });
    expect(picked?.id).toBe('machine-a');
  });
});
