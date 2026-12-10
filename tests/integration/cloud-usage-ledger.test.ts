/**
 * 云端浏览器的费用与审计集成测试（PR-2b）
 *
 * 真实管理端（buildManager）+ 真实数据库（CI 为 MySQL 8.0 / 5.7，本地 sqlite）+ mock gRPC 层。
 * 一个云端会话走完三条结束路径，每条恰好一条流水、end_reason 正确、只结一次：
 * 1. 创建 → 主动释放（released）
 * 2. 创建 → 机器上报 disconnected（disconnected）→ 保活期内重连（重开流水）→ 再结束（两段墙钟合计）
 * 3. 创建 → 机器上报 error（reason 照抄进 end_reason）
 * 本地会话不产生流水。
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

vi.mock('../../src/services/machine-grpc/index.js', () => ({
  connectionManager: {
    getAllConnectedMachines: vi.fn((): string[] => []),
    getActiveConnections: vi.fn(() => 0),
    isConnected: vi.fn(() => true),
    launchBrowser: vi.fn(async (machineId: string, sessionId: string) => ({
      browser_ws_endpoint: 'ws://127.0.0.1:9222/devtools/browser/cloud-usage-integration-test',
      port: 9222,
      ...(machineId === GATEWAY
        ? {
            remote_provider: 'cf-free',
            remote_session_id: `provider-${sessionId.slice(0, 8)}`,
            // proto-loader longs: String——管理端拿到的就是十进制字符串；回拨 5 秒让首段时长确定 > 0
            remote_started_at_ms: String(Date.now() - 5000),
          }
        : {}),
    })),
    closeBrowser: vi.fn(async () => true),
    getMachineStatus: vi.fn(async () => ({ active_sessions: 0 })),
    sendShutdownCommand: vi.fn(),
    sendHeartbeatRequestsToAll: vi.fn(),
    removeConnection: vi.fn(async () => {}),
    reclaimIdleSessions: vi.fn(async () => ({ reclaimed_session_ids: [], skipped: 0 })),
  },
  startGrpcServer: vi.fn(),
}));

const LOCAL_MACHINE = 'usage-machine-local';
const GATEWAY = 'usage-gateway-1';

describe('云端用量流水集成测试（费用与审计）', () => {
  let db: any;
  let app: FastifyInstance;
  let createTestUser: any;
  let SessionStatus: any;
  let CloudUsageLedger: any;

  const clearTables = async (): Promise<void> => {
    await db('remote_browser_usage').del();
    await db('remote_provider_pricing').del();
    await db('remote_usage_reconciliation').del();
    await db('operation_logs').del();
    await db('sessions').del();
    await db('credit_history').del();
    await db('webhook_events').del();
    await db('users').del();
    await db('machines').del();
  };

  const setup = async (): Promise<{ userId: number; token: string }> => {
    const user = await createTestUser({ credits: 100 });
    await db('users').where({ id: user.id }).update({ allow_cloud: 1 });
    const { generateToken } = await import('../../src/utils/auth.js');
    const token = generateToken({ id: user.id, username: user.username, role: user.role });

    await db('machines').insert([
      {
        id: LOCAL_MACHINE,
        hostname: 'host-local',
        ip: '127.0.0.1',
        instance_count: 0,
        max_instances: 1,
        backend_type: 'local',
        scheduling_tier: 'primary',
        status: 'online',
        last_seen: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      },
      {
        id: GATEWAY,
        hostname: 'host-gateway',
        ip: '127.0.0.2',
        instance_count: 0,
        max_instances: 4,
        backend_type: 'remote',
        scheduling_tier: 'fallback',
        remote_providers: JSON.stringify([{ name: 'cf-free', kind: 'cloudflare', maxConcurrent: 3 }]),
        status: 'online',
        last_seen: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      },
    ]);

    const grpcModule = await import('../../src/services/machine-grpc/index.js');
    vi.mocked(grpcModule.connectionManager.getAllConnectedMachines).mockReturnValue([LOCAL_MACHINE, GATEWAY]);

    return { userId: user.id, token };
  };

  const createCloudSession = async (token: string): Promise<{ statusCode: number; sessionId?: string }> => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { authorization: `Bearer ${token}` },
      payload: { cloud: true },
    });
    return { statusCode: res.statusCode, sessionId: res.json()?.data?.id };
  };

  const usageRows = async (sessionId: string): Promise<any[]> =>
    db('remote_browser_usage').where({ session_id: sessionId });

  /** 机器端会话状态上报的真实处理路径（ConnectionMessageHandler） */
  const reportStatus = async (
    machineId: string,
    sessionId: string,
    status: string,
    extra: Record<string, unknown> = {}
  ): Promise<void> => {
    const { ConnectionMessageHandler } = await import('../../src/services/machine-grpc/connection-message-handler.js');
    const handler = new ConnectionMessageHandler({ sendCloseBrowserCommand: vi.fn() } as never);
    await handler.handle(machineId, {
      session_status: { session_id: sessionId, status, duration: 0, ...extra },
    } as never);
  };

  beforeAll(async () => {
    const dbModule = await import('../../src/config/database.js');
    db = dbModule.db;
    await dbModule.initDatabase();

    const migrationsModule = await import('../../src/models/migrations.js');
    await migrationsModule.runMigrations();
    // 价目种子（幂等）
    const { RemotePricingModel } = await import('../../src/models/remote/remote-pricing.model.js');
    await RemotePricingModel.seedDefaults(db);

    const factoriesModule = await import('../helpers/factories.js');
    createTestUser = factoriesModule.createTestUser;
    const typesModule = await import('../../src/shared/types/index.js');
    SessionStatus = typesModule.SessionStatus;
    CloudUsageLedger = await import('../../src/services/cloud-usage-ledger.service.js');

    const managerModule = await import('../../src/manager/app.js');
    app = await managerModule.buildManager();
    await app.ready();
  });

  afterAll(async () => {
    await clearTables();
    await app.close();
  });

  beforeEach(async () => {
    await clearTables();
    // clearTables 会把价目表清掉：流水开记录要读价目快照，这里把默认价目补回来
    const { RemotePricingModel } = await import('../../src/models/remote/remote-pricing.model.js');
    await RemotePricingModel.seedDefaults(db);
  });

  it('路径 1：创建 → 主动释放，恰好一条流水、end_reason=released、只结一次', async () => {
    const { token } = await setup();

    const created = await createCloudSession(token);
    expect(created.statusCode).toBe(201);
    const sessionId = created.sessionId!;

    let rows = await usageRows(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0].provider).toBe('cf-free');
    expect(rows[0].provider_kind).toBe('cloudflare');
    expect(rows[0].scheduling_tier).toBe('fallback');
    expect(rows[0].placement).toBe('cloud_only');
    // 价目快照（cloudflare $0.09/小时）
    expect(Number(rows[0].unit_price_per_hour)).toBeCloseTo(0.09, 6);
    expect(rows[0].ended_at).toBeNull();

    const release = await app.inject({
      method: 'POST',
      url: `/api/sessions/${sessionId}/release`,
      headers: { authorization: `Bearer ${token}` },
    });
    expect(release.statusCode).toBe(200);

    rows = await usageRows(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0].end_reason).toBe('released');
    expect(rows[0].ended_at).toBeTruthy();
    const durationAfterFirst = Number(rows[0].duration_seconds);
    expect(durationAfterFirst).toBeGreaterThan(0);
    const snapshot = { ...rows[0] };

    // 再释放一次 / 再结算一次：只结一次，字段不再变
    await app.inject({
      method: 'POST',
      url: `/api/sessions/${sessionId}/release`,
      headers: { authorization: `Bearer ${token}` },
    });
    await CloudUsageLedger.settleCloudUsage(sessionId, 'disconnected');

    rows = await usageRows(sessionId);
    expect(rows).toHaveLength(1);
    expect(Number(rows[0].duration_seconds)).toBe(durationAfterFirst);
    expect(rows[0].end_reason).toBe(snapshot.end_reason);
  });

  it('路径 2：创建 → 断开超时结算 → 保活期内重连（重开）→ 再结束（两段墙钟合计）', async () => {
    const { token } = await setup();
    const created = await createCloudSession(token);
    const sessionId = created.sessionId!;

    // 机器上报 disconnected（duration 0 → 按 start_time 算墙钟），管理端 markDisconnected 结算
    await reportStatus(GATEWAY, sessionId, 'disconnected');

    let rows = await usageRows(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0].end_reason).toBe('disconnected');
    expect(rows[0].ended_at).toBeTruthy();
    const firstDuration = Number(rows[0].duration_seconds);
    expect(firstDuration).toBeGreaterThan(0);

    // 保活期内重连：机器上报 connected，会话行从终态恢复；流水要重新打开
    await reportStatus(GATEWAY, sessionId, 'connected');

    rows = await usageRows(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0].ended_at).toBeNull();
    expect(rows[0].end_reason).toBeNull();
    // 已结合计保留
    expect(Number(rows[0].duration_seconds)).toBe(firstDuration);
    // 会话行恢复成 connected
    const session = await db('sessions').where({ id: sessionId }).first();
    expect(session.status).toBe(SessionStatus.CONNECTED);

    // 再结束：同一条流水关闭，时长按两段墙钟合计（大于第一段）。
    // 等 2.1 秒：MySQL 的 DATETIME(0) 写入时对小数秒四舍五入，段起点最多被拨快 0.5 秒，
    // 第二段要留足余量，整秒下取整后仍 > 0
    await new Promise((resolve) => setTimeout(resolve, 2100));
    await reportStatus(GATEWAY, sessionId, 'disconnected');
    rows = await usageRows(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0].end_reason).toBe('disconnected');
    expect(rows[0].ended_at).toBeTruthy();
    expect(Number(rows[0].duration_seconds)).toBeGreaterThan(firstDuration);
  });

  it('路径 3：机器上报 error（带 reason）——reason 照抄进 end_reason，只结一次', async () => {
    const { token } = await setup();
    const created = await createCloudSession(token);
    const sessionId = created.sessionId!;

    await reportStatus(GATEWAY, sessionId, 'error', { reason: 'remote_disconnected' });

    let rows = await usageRows(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0].end_reason).toBe('remote_disconnected');
    expect(rows[0].ended_at).toBeTruthy();

    // 重复上报 error：流水不再变
    await reportStatus(GATEWAY, sessionId, 'error', { reason: 'remote_disconnected' });
    rows = await usageRows(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0].end_reason).toBe('remote_disconnected');
  });

  it('机器上报 error 不带 reason 时按 remote_disconnected 记', async () => {
    const { token } = await setup();
    const created = await createCloudSession(token);
    const sessionId = created.sessionId!;

    await reportStatus(GATEWAY, sessionId, 'error');
    const rows = await usageRows(sessionId);
    expect(rows).toHaveLength(1);
    expect(rows[0].end_reason).toBe('remote_disconnected');
  });

  it('本地会话不产生流水，关 / 重开对它是空操作', async () => {
    const { userId } = await setup();
    const localSessionId = 'local-session-1';
    await db('sessions').insert({
      id: localSessionId,
      user_id: userId,
      machine_id: LOCAL_MACHINE,
      status: SessionStatus.CONNECTED,
      options: '{}',
      backend_type: 'local',
      start_time: new Date(),
      end_time: null,
      duration: 0,
      credits_used: 1,
      created_at: new Date(),
      updated_at: new Date(),
    });

    await CloudUsageLedger.settleCloudUsage(localSessionId, 'released');
    await CloudUsageLedger.reopenCloudUsage(localSessionId);
    expect(await usageRows(localSessionId)).toHaveLength(0);
    expect((await db('sessions').where({ id: localSessionId }).first()).status).toBe(SessionStatus.CONNECTED);
  });

  it('预算护栏：当日用量到预算后，只有这一家 kind 的网关不再接新会话', async () => {
    const { token } = await setup();
    const created = await createCloudSession(token);
    const sessionId = created.sessionId!;
    await reportStatus(GATEWAY, sessionId, 'disconnected');

    // cloudflare 的每日预算 = 600 秒；把当日 billable 抬到 600
    await db('remote_browser_usage')
      .where({ session_id: sessionId })
      .update({ billable_seconds: 600, duration_seconds: 600 });
    const { resetCloudBudgetCache } = await import('../../src/services/cloud-budget.service.js');
    resetCloudBudgetCache();

    // 第二个会话：cloudflare 用完、网关没有别的 provider → 503（没有可用的云端机器）
    const second = await createCloudSession(token);
    expect(second.statusCode).toBe(503);

    // 价目预算改大后（缓存重置）恢复派发
    await db('remote_provider_pricing').where({ provider_kind: 'cloudflare' }).update({ daily_budget_seconds: 60000 });
    resetCloudBudgetCache();
    const third = await createCloudSession(token);
    expect(third.statusCode).toBe(201);
  });
});
