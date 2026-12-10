/**
 * 管理端「云端浏览器」四个接口的路由级单测（PR-2b，真实 sqlite + 真实服务层）
 *
 * - 总览的数字和流水逐项对得上（固定数据手算核对）
 * - 改价目写审计（operation_logs 带改前改后）；非法 kind / 负数价格 400
 * - 录对账：our_seconds / our_cost 按流水算出、差额返回、写审计
 * - 鉴权：未登录 401
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import { ajvOptions } from '../../../plugins/ajv-options.js';
import errorHandlerPlugin from '../../../plugins/error-handler.plugin.js';
import { db, initDatabase } from '../../../config/database.js';
import { clearAllTables } from '../../helpers/database.js';
import { hashPassword } from '../../../utils/auth.js';
import { UserModel } from '../../../models/user.model.js';
import { UserRole, UserStatus } from '../../../shared/types/index.js';

const mockAuth = vi.hoisted(() => ({ behavior: 'reject' as 'reject' | 'pass' }));

vi.mock('../../../routes/admin-api/authenticate.js', () => ({
  createAuthenticate: () => async (request: Record<string, unknown>, reply: Record<string, unknown>) => {
    if (mockAuth.behavior === 'reject') {
      return reply.status(401).send({ success: false, error: '未授权' });
    }
    request.user = { id: 7, role: 'admin' };
  },
}));

function buildApp(): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, ajv: ajvOptions });
  app.decorate('verifyJWT', async () => {});
  app.decorateRequest('user', undefined as unknown as Record<string, unknown>);
  app.register(errorHandlerPlugin);
  return import('../../../routes/admin-cloud-api.routes.js').then((mod) => {
    app.register(mod.default);
    return app.ready().then(() => app);
  });
}

// 固定数据（2026-12-10，全部手算可核对）：
// 行 A：cloudflare（$0.09/小时，当日免费 600 秒），跑 700 秒 → billable 700、全价 0.0175、免 600、计费 0.0025
// 行 B：hyperbrowser（$0.10/小时，无免费额度），跑 37 秒 → billable 37、0.001028
const DAY = '2026-12-10';
const ROW_A_STARTED = `${DAY}T08:00:00.000Z`;
const ROW_B_STARTED = `${DAY}T09:30:00.000Z`;
const ESTIMATED_A = 0.0175;
const ESTIMATED_B = 0.001028;
const CHARGED_A = 0.0025;
async function seedFixedData(): Promise<{ userA: number; userB: number }> {
  const password = await hashPassword('password123');
  const userA = await UserModel.create({
    username: `cloud_a_${Math.random().toString(36).slice(2, 8)}`,
    password,
    role: UserRole.USER,
    status: UserStatus.ACTIVE,
    credits: 100,
  });
  const userB = await UserModel.create({
    username: `cloud_b_${Math.random().toString(36).slice(2, 8)}`,
    password,
    role: UserRole.USER,
    status: UserStatus.ACTIVE,
    credits: 100,
  });
  if (!userA || !userB) throw new Error('failed to create users');

  await db('remote_provider_pricing').insert({
    provider_kind: 'cloudflare',
    display_name: 'Cloudflare Browser Run',
    currency: 'USD',
    price_per_hour: 0.09,
    billing_increment_seconds: 1,
    free_daily_seconds: 600,
    free_monthly_seconds: null,
    quota_reset_hour_utc: 0,
    daily_budget_seconds: 600,
    created_at: new Date(),
    updated_at: new Date(),
  });
  await db('remote_provider_pricing').insert({
    provider_kind: 'hyperbrowser',
    display_name: 'Hyperbrowser',
    currency: 'USD',
    price_per_hour: 0.1,
    billing_increment_seconds: 1,
    free_daily_seconds: null,
    free_monthly_seconds: null,
    quota_reset_hour_utc: 0,
    daily_budget_seconds: null,
    created_at: new Date(),
    updated_at: new Date(),
  });

  await db('machines').insert({
    id: 'gw-fixed',
    hostname: 'gw-fixed-host',
    ip: '127.0.0.1',
    instance_count: 0,
    max_instances: 10,
    backend_type: 'remote',
    scheduling_tier: 'fallback',
    status: 'online',
    last_seen: new Date(),
    created_at: new Date(),
    updated_at: new Date(),
  });

  const insertUsage = async (row: {
    sessionId: string;
    userId: number;
    kind: string;
    startedAt: string;
    duration: number;
    billable: number;
    estimated: number;
    freeQuota: number;
    charged: number;
    endReason: string;
    placement?: string;
    startedAtOverride?: Date;
    open?: boolean;
  }): Promise<void> => {
    await db('remote_browser_usage').insert({
      session_id: row.sessionId,
      user_id: row.userId,
      machine_id: 'gw-fixed',
      provider: 'p1',
      provider_kind: row.kind,
      provider_session_id: 'provider-1',
      scheduling_tier: 'fallback',
      placement: row.placement ?? 'auto',
      started_at: row.startedAtOverride ?? new Date(row.startedAt),
      segment_started_at: row.startedAtOverride ?? new Date(row.startedAt),
      ended_at: row.open ? null : new Date(new Date(row.startedAt).getTime() + row.duration * 1000),
      duration_seconds: row.duration,
      end_reason: row.open ? null : row.endReason,
      pricing_id: null,
      unit_price_per_hour: row.kind === 'cloudflare' ? 0.09 : 0.1,
      currency: 'USD',
      billing_increment_seconds: 1,
      free_daily_seconds: row.kind === 'cloudflare' ? 600 : null,
      free_monthly_seconds: null,
      quota_reset_hour_utc: 0,
      billable_seconds: row.billable,
      estimated_cost: row.estimated,
      free_daily_used_seconds: row.freeQuota,
      free_monthly_used_seconds: 0,
      free_quota_seconds: row.freeQuota,
      charged_cost: row.charged,
      created_at: new Date(row.startedAt),
      updated_at: new Date(row.startedAt),
    });
  };

  await insertUsage({
    sessionId: 'fixed-a',
    userId: userA.id,
    kind: 'cloudflare',
    startedAt: ROW_A_STARTED,
    duration: 700,
    billable: 700,
    estimated: ESTIMATED_A,
    freeQuota: 600,
    charged: CHARGED_A,
    endReason: 'released',
  });
  await insertUsage({
    sessionId: 'fixed-b',
    userId: userB.id,
    kind: 'hyperbrowser',
    startedAt: ROW_B_STARTED,
    duration: 37,
    billable: 37,
    estimated: ESTIMATED_B,
    freeQuota: 0,
    charged: ESTIMATED_B,
    endReason: 'remote_disconnected',
    // 点名要云端的请求（cloud: true）：给 byPlacement / placement 筛选一组真实两边的样本
    placement: 'cloud_only',
  });

  return { userA: userA.id, userB: userB.id };
}

describe('管理端「云端浏览器」接口', () => {
  let app: FastifyInstance;
  let userIds: { userA: number; userB: number };

  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();
    mockAuth.behavior = 'pass';
    userIds = await seedFixedData();
    app = await buildApp();
  });

  it('未登录访问回 401', async () => {
    mockAuth.behavior = 'reject';
    const res = await app.inject({ method: 'GET', url: '/api/admin/cloud/overview' });
    expect(res.statusCode).toBe(401);
  });

  it('总览：汇总卡片 / 按天 / 按 kind / 按账号 / 按档位 / 按结束原因和流水逐项对得上', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/admin/cloud/overview' });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;

    // 汇总：2 条流水、737 秒、全价 0.0175 + 0.001028 = 0.018528、免 600 秒、计费 0.0025 + 0.001028
    expect(data.summary.sessions).toBe(2);
    expect(data.summary.totalSeconds).toBe(737);
    expect(data.summary.estimatedCost).toBeCloseTo(0.018528, 6);
    expect(data.summary.freeQuotaSeconds).toBe(600);
    expect(data.summary.chargedCost).toBeCloseTo(0.003528, 6);
    expect(data.summary.activeSessions).toBe(0);

    // 按天：两条都在 2026-12-10
    expect(data.daily).toHaveLength(1);
    expect(data.daily[0].date).toBe(DAY);
    expect(data.daily[0].sessions).toBe(2);
    expect(data.daily[0].seconds).toBe(737);
    expect(data.daily[0].estimatedCost).toBeCloseTo(0.018528, 6);

    // 按 kind：cloudflare 700 秒 / hyperbrowser 37 秒，附当前价目
    const cloudflare = data.byProviderKind.find((item: { providerKind: string }) => item.providerKind === 'cloudflare');
    const hyper = data.byProviderKind.find((item: { providerKind: string }) => item.providerKind === 'hyperbrowser');
    expect(cloudflare.sessions).toBe(1);
    expect(cloudflare.seconds).toBe(700);
    expect(cloudflare.estimatedCost).toBeCloseTo(ESTIMATED_A, 6);
    expect(cloudflare.freeQuotaSeconds).toBe(600);
    expect(cloudflare.unitPricePerHour).toBeCloseTo(0.09, 6);
    expect(cloudflare.dailyBudgetSeconds).toBe(600);
    expect(cloudflare.todayBillableSeconds).toBe(700);
    expect(hyper.seconds).toBe(37);
    expect(hyper.unitPricePerHour).toBeCloseTo(0.1, 6);
    expect(hyper.dailyBudgetSeconds).toBeNull();

    // 按账号：A 一条 700 秒、B 一条 37 秒
    const accountA = data.byAccount.find((item: { userId: number }) => item.userId === userIds.userA);
    const accountB = data.byAccount.find((item: { userId: number }) => item.userId === userIds.userB);
    expect(accountA.sessions).toBe(1);
    expect(accountA.seconds).toBe(700);
    expect(accountA.estimatedCost).toBeCloseTo(ESTIMATED_A, 6);
    expect(accountB.seconds).toBe(37);

    // 按档位 / 结束原因
    expect(data.byTier).toHaveLength(1);
    expect(data.byTier[0].schedulingTier).toBe('fallback');
    const released = data.byEndReason.find((item: { endReason: string }) => item.endReason === 'released');
    const remoteLost = data.byEndReason.find((item: { endReason: string }) => item.endReason === 'remote_disconnected');
    expect(released.sessions).toBe(1);
    expect(remoteLost.sessions).toBe(1);

    // 按放置方式：auto（兜底）1 条 700 秒、cloud_only（点名云端）1 条 37 秒，口径与 byTier 一致
    const auto = data.byPlacement.find((item: { placement: string }) => item.placement === 'auto');
    const cloudOnly = data.byPlacement.find((item: { placement: string }) => item.placement === 'cloud_only');
    expect(auto).toEqual({ placement: 'auto', sessions: 1, seconds: 700, estimatedCost: expect.any(Number) });
    expect(auto.estimatedCost).toBeCloseTo(ESTIMATED_A, 6);
    expect(cloudOnly.sessions).toBe(1);
    expect(cloudOnly.seconds).toBe(37);
    expect(cloudOnly.estimatedCost).toBeCloseTo(ESTIMATED_B, 6);
  });

  it('流水分页：时间范围筛选；总览的汇总与流水列表的 total 一致', async () => {
    const all = await app.inject({ method: 'GET', url: '/api/admin/cloud/usage' });
    expect(all.statusCode).toBe(200);
    const allData = all.json().data;
    expect(allData.total).toBe(2);
    expect(allData.items).toHaveLength(2);
    // 按开始时间倒序：B（09:30）在前
    expect(allData.items[0].sessionId).toBe('fixed-b');
    expect(allData.items[0].endReason).toBe('remote_disconnected');
    expect(allData.items[1].sessionId).toBe('fixed-a');
    // 金额 / 免费额度
    expect(allData.items[1].estimatedCost).toBeCloseTo(ESTIMATED_A, 6);
    expect(allData.items[1].freeQuotaSeconds).toBe(600);
    expect(allData.items[1].chargedCost).toBeCloseTo(CHARGED_A, 6);
    expect(allData.items[1].machineHostname).toBe('gw-fixed-host');

    // 时间范围：只看 12-10 当天两条；11 日一条都没有
    const sameDay = await app.inject({ method: 'GET', url: `/api/admin/cloud/usage?from=${DAY}&to=${DAY}` });
    expect(sameDay.json().data.total).toBe(2);
    const nextDay = await app.inject({ method: 'GET', url: `/api/admin/cloud/usage?from=2026-12-11` });
    expect(nextDay.json().data.total).toBe(0);

    // 结束原因 / provider kind 筛选
    const released = await app.inject({ method: 'GET', url: '/api/admin/cloud/usage?endReason=released' });
    expect(released.json().data.total).toBe(1);
    expect(released.json().data.items[0].sessionId).toBe('fixed-a');
    const byKind = await app.inject({ method: 'GET', url: '/api/admin/cloud/usage?providerKind=hyperbrowser' });
    expect(byKind.json().data.total).toBe(1);

    // 非法结束原因 → 400
    const badReason = await app.inject({ method: 'GET', url: '/api/admin/cloud/usage?endReason=nope' });
    expect(badReason.statusCode).toBe(400);

    // 放置方式筛选（等值过滤）：cloud_only 只剩 B，auto 只剩 A；非法值 400
    const cloudOnly = await app.inject({ method: 'GET', url: '/api/admin/cloud/usage?placement=cloud_only' });
    expect(cloudOnly.json().data.total).toBe(1);
    expect(cloudOnly.json().data.items[0].sessionId).toBe('fixed-b');
    const autoOnly = await app.inject({ method: 'GET', url: '/api/admin/cloud/usage?placement=auto' });
    expect(autoOnly.json().data.total).toBe(1);
    expect(autoOnly.json().data.items[0].sessionId).toBe('fixed-a');
    const badPlacement = await app.inject({ method: 'GET', url: '/api/admin/cloud/usage?placement=nope' });
    expect(badPlacement.statusCode).toBe(400);
  });

  it('总览：在跑的云端会话也计入今日已用（与预算护栏同口径）', async () => {
    // 把 fixed-a 改成「还在跑」：ended_at 清空、billable_seconds 还是 0、段起点拨到 700 秒前
    await db('remote_browser_usage')
      .where({ session_id: 'fixed-a' })
      .update({
        ended_at: null,
        end_reason: null,
        duration_seconds: 0,
        billable_seconds: 0,
        segment_started_at: new Date(Date.now() - 700 * 1000),
        updated_at: new Date(),
      });

    const res = await app.inject({ method: 'GET', url: '/api/admin/cloud/overview' });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;

    // 在跑 700+ 秒要算进今日已用（旧实现只汇总已结的 billable_seconds，这里是 0）
    const cloudflare = data.byProviderKind.find((item: { providerKind: string }) => item.providerKind === 'cloudflare');
    expect(cloudflare.todayBillableSeconds).toBeGreaterThanOrEqual(700);
    // 流水行条数不受影响：总览与流水列表的 total 仍一致
    expect(data.summary.sessions).toBe(2);
    const usage = await app.inject({ method: 'GET', url: '/api/admin/cloud/usage' });
    expect(usage.json().data.total).toBe(2);
  });

  it('价目：全表返回；改价目落库 + 写审计（改前改后）；非法 kind / 负数价格 400', async () => {
    const list = await app.inject({ method: 'GET', url: '/api/admin/cloud/pricing' });
    expect(list.statusCode).toBe(200);
    const items = list.json().data.items;
    expect(items.map((item: { providerKind: string }) => item.providerKind)).toContain('cloudflare');

    const put = await app.inject({
      method: 'PUT',
      url: '/api/admin/cloud/pricing/cloudflare',
      payload: { pricePerHour: 0.2, dailyBudgetSeconds: 1200, notes: '调价' },
    });
    expect(put.statusCode).toBe(200);
    expect(put.json().data.pricePerHour).toBeCloseTo(0.2, 6);
    expect(put.json().data.dailyBudgetSeconds).toBe(1200);

    const row = await db('remote_provider_pricing').where({ provider_kind: 'cloudflare' }).first();
    expect(Number(row.price_per_hour)).toBe(0.2);
    expect(Number(row.updated_by)).toBe(7);

    const log = await db('operation_logs').orderBy('id', 'desc').first();
    expect(log.action).toBe('更新云端浏览器价目');
    const details = JSON.parse(log.details);
    expect(details.kind).toBe('cloudflare');
    expect(details.before.pricePerHour).toBeCloseTo(0.09, 6);
    expect(details.after.pricePerHour).toBeCloseTo(0.2, 6);

    // 新 kind：upsert 建出全量字段
    const create = await app.inject({
      method: 'PUT',
      url: '/api/admin/cloud/pricing/newvendor',
      payload: { pricePerHour: 0.05, displayName: 'New Vendor' },
    });
    expect(create.statusCode).toBe(200);
    expect(create.json().data.providerKind).toBe('newvendor');
    expect(create.json().data.currency).toBe('USD');

    // 非法 kind / 负数价格 → 400
    expect(
      (await app.inject({ method: 'PUT', url: '/api/admin/cloud/pricing/bad_kind!', payload: { pricePerHour: 1 } }))
        .statusCode
    ).toBe(400);
    expect(
      (await app.inject({ method: 'PUT', url: '/api/admin/cloud/pricing/cloudflare', payload: { pricePerHour: -1 } }))
        .statusCode
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'PUT',
          url: '/api/admin/cloud/pricing/cloudflare',
          payload: { billingIncrementSeconds: 0 },
        })
      ).statusCode
    ).toBe(400);
  });

  it('对账：our 数字按流水算出、差额正确、写审计；非法期间 400；重复录入是更新', async () => {
    const post = await app.inject({
      method: 'POST',
      url: '/api/admin/cloud/reconciliation',
      payload: {
        period: DAY,
        providerKind: 'cloudflare',
        reportedSeconds: 690,
        reportedCost: 0.018,
        note: '从厂商后台抄',
      },
    });
    expect(post.statusCode).toBe(200);
    const item = post.json().data;
    expect(item.ourSeconds).toBe(700);
    expect(item.ourCost).toBeCloseTo(ESTIMATED_A, 6);
    // 差额 = 我们 700 − 厂商 690 = 10
    expect(item.differenceSeconds).toBe(10);
    expect(item.enteredBy).toBe(7);

    const log = await db('operation_logs').orderBy('id', 'desc').first();
    expect(log.action).toBe('录入云端浏览器对账');
    const details = JSON.parse(log.details);
    expect(details.ourSeconds).toBe(700);
    expect(details.reportedSeconds).toBe(690);

    // 重复录入 → 更新同一行
    const again = await app.inject({
      method: 'POST',
      url: '/api/admin/cloud/reconciliation',
      payload: { period: DAY, providerKind: 'cloudflare', reportedSeconds: 700 },
    });
    expect(again.statusCode).toBe(200);
    expect(again.json().data.differenceSeconds).toBe(0);
    const rows = await db('remote_usage_reconciliation');
    expect(rows).toHaveLength(1);

    // 按 period 查询
    const list = await app.inject({ method: 'GET', url: `/api/admin/cloud/reconciliation?period=${DAY}` });
    expect(list.json().data.items).toHaveLength(1);

    // 非法期间 / 负数 → 400
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/admin/cloud/reconciliation',
          payload: { period: '2026-13', providerKind: 'cloudflare' },
        })
      ).statusCode
    ).toBe(400);
    expect(
      (
        await app.inject({
          method: 'POST',
          url: '/api/admin/cloud/reconciliation',
          payload: { period: DAY, providerKind: 'cloudflare', reportedSeconds: -5 },
        })
      ).statusCode
    ).toBe(400);
  });
});
