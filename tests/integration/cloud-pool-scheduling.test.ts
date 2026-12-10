/**
 * 云端浏览器池化调度集成测试（PR-2a）
 *
 * 真实管理端（buildManager：路由 / 鉴权 / schema 全真）+ 真实数据库
 * （CI 集成矩阵为 MySQL 8.0 / 5.7，本地 sqlite 也能跑）+ mock 掉 gRPC 层
 * （验证的是「调度决策落在哪台机器」，不需要真浏览器；launchBrowser 回假端点）。
 *
 * 机器布局：一台本地机器（并发 1，主力）+ 一个云端网关（并发 2，兜底档）。
 * - 开了云端的账号：第 1 个会话落本地主力；第 2 个会话本地满 → 落云端网关（兜底档）；
 *   响应里 isCloud / cloudProvider 与落点一致
 * - 没开云端的账号：本地满后第 2 个会话得到「并发已满」，绝不落云端网关
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

// gRPC 层整体 mock：getAllConnectedMachines 决定「哪些机器在线」；launchBrowser 按落点机器回假端点，
// 云端网关额外带 remote_*（等价机器端自报：本地会话不带、云端会话带 provider 与厂商会话 id）
vi.mock('../../src/services/machine-grpc/index.js', () => ({
  connectionManager: {
    getAllConnectedMachines: vi.fn((): string[] => []),
    getActiveConnections: vi.fn(() => 0),
    isConnected: vi.fn(() => true),
    launchBrowser: vi.fn(async (machineId: string, sessionId: string) => ({
      browser_ws_endpoint: 'ws://127.0.0.1:9222/devtools/browser/cloud-pool-integration-test',
      port: 9222,
      ...(machineId === GATEWAY
        ? { remote_provider: 'cf-free', remote_session_id: `provider-${sessionId.slice(0, 8)}` }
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

const LOCAL_MACHINE = 'pool-machine-local';
const GATEWAY = 'pool-gateway-1';

describe('云端浏览器池化调度集成测试', () => {
  let db: any;
  let app: FastifyInstance;
  let createTestUser: any;
  let SessionStatus: any;

  /** 用应用自己的连接清表（dialect 无关），与 session-affinity 集成测试同一套做法 */
  const clearCoreTables = async (): Promise<void> => {
    await db('sessions').del();
    await db('credit_history').del();
    await db('webhook_events').del();
    await db('users').del();
    await db('machines').del();
  };

  const seedMachine = async (
    id: string,
    opts: { maxInstances: number; backendType?: 'local' | 'remote'; schedulingTier?: string }
  ): Promise<void> => {
    await db('machines').insert({
      id,
      hostname: `host-${id}`,
      ip: '127.0.0.1',
      instance_count: 0,
      max_instances: opts.maxInstances,
      backend_type: opts.backendType ?? 'local',
      scheduling_tier: opts.schedulingTier ?? 'primary',
      status: 'online',
      last_seen: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
  };

  /** 建一个带点数的用户（可选开云端），注册本地机器 + 云端网关，mock 两台在线 */
  const setup = async (allowCloud: boolean): Promise<{ userId: number; token: string }> => {
    const user = await createTestUser({ credits: 100 });
    if (allowCloud) {
      await db('users').where({ id: user.id }).update({ allow_cloud: 1 });
    }
    const { generateToken } = await import('../../src/utils/auth.js');
    const token = generateToken({ id: user.id, username: user.username, role: user.role });

    await seedMachine(LOCAL_MACHINE, { maxInstances: 1 });
    await seedMachine(GATEWAY, { maxInstances: 2, backendType: 'remote', schedulingTier: 'fallback' });

    const grpcModule = await import('../../src/services/machine-grpc/index.js');
    vi.mocked(grpcModule.connectionManager.getAllConnectedMachines).mockReturnValue([LOCAL_MACHINE, GATEWAY]);

    return { userId: user.id, token };
  };

  const createSession = async (token: string, payload: Record<string, unknown> = {}) => {
    return app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
  };

  const countCreatedSessionsOn = async (userId: number, machineId: string): Promise<number> => {
    const row = await db('sessions')
      .where({ user_id: userId, machine_id: machineId, status: SessionStatus.CREATED })
      .count('id as count')
      .first();
    return Number(row ? row.count : 0);
  };

  beforeAll(async () => {
    const dbModule = await import('../../src/config/database.js');
    db = dbModule.db;
    await dbModule.initDatabase();

    const migrationsModule = await import('../../src/models/migrations.js');
    await migrationsModule.runMigrations();

    const factoriesModule = await import('../helpers/factories.js');
    createTestUser = factoriesModule.createTestUser;
    const typesModule = await import('../../src/shared/types/index.js');
    SessionStatus = typesModule.SessionStatus;

    const managerModule = await import('../../src/manager/app.js');
    app = await managerModule.buildManager();
    await app.ready();
  });

  afterAll(async () => {
    await clearCoreTables();
    await app.close();
  });

  beforeEach(async () => {
    await clearCoreTables();
  });

  it('POOL-I1: 开了云端的账号——第 1 个会话落本地主力，第 2 个落云端网关（兜底档）', async () => {
    const { userId, token } = await setup(true);

    const first = await createSession(token);
    expect(first.statusCode).toBe(201);
    expect(first.json().data.isCloud).toBe(false);
    expect(first.json().data.cloudProvider).toBeNull();
    expect(await countCreatedSessionsOn(userId, LOCAL_MACHINE)).toBe(1);

    const second = await createSession(token);
    expect(second.statusCode).toBe(201);
    expect(second.json().data.isCloud).toBe(true);
    expect(second.json().data.cloudProvider).toBe('cf-free');
    expect(await countCreatedSessionsOn(userId, GATEWAY)).toBe(1);

    // 会话行的机器类型快照 + 远端信息：backend_type=remote、provider 与厂商会话 id 都落库
    const gatewaySession = await db('sessions')
      .where({ user_id: userId, machine_id: GATEWAY })
      .orderBy('created_at', 'desc')
      .first();
    expect(gatewaySession.backend_type).toBe('remote');
    expect(gatewaySession.remote_provider).toBe('cf-free');
    expect(gatewaySession.remote_session_id).toContain('provider-');
    // 本地会话行不落远端信息
    const localSession = await db('sessions')
      .where({ user_id: userId, machine_id: LOCAL_MACHINE })
      .orderBy('created_at', 'desc')
      .first();
    expect(localSession.backend_type).toBe('local');
    expect(localSession.remote_provider).toBeNull();
  });

  it('POOL-I2: 没开云端的账号——本地满后得到「并发已满」，绝不落云端网关', async () => {
    // 开了云端的账号先把本地机器占满（顺带验证兜底档不受影响）
    const firstUser = await setup(true);
    expect((await createSession(firstUser.token)).statusCode).toBe(201);

    // 没开云端的账号
    const user = await createTestUser({ credits: 100 });
    const { generateToken } = await import('../../src/utils/auth.js');
    const token = generateToken({ id: user.id, username: user.username, role: user.role });

    const response = await createSession(token);

    expect(response.statusCode).toBe(503);
    expect(response.body).toContain('并发已满');
    // 云端网关没有接到这个账号的任何会话
    expect(await countCreatedSessionsOn(user.id, GATEWAY)).toBe(0);
    // 错误文案带「未开通云端浏览器」提示（确实存在云端机器时才补）
    expect(response.body).toContain('未开通云端浏览器');
  });

  it('POOL-I3: cloud: true 而账号没开云端 → 403 + 明确报错，不占用任何机器', async () => {
    const { userId, token } = await setup(false);

    const response = await createSession(token, { cloud: true });

    expect(response.statusCode).toBe(403);
    expect(response.body).toContain('该账号未开通云端浏览器');
    expect(await countCreatedSessionsOn(userId, LOCAL_MACHINE)).toBe(0);
    expect(await countCreatedSessionsOn(userId, GATEWAY)).toBe(0);
  });

  it('POOL-I4: cloud: true 且账号开了云端 → 即使主力有空也只落云端', async () => {
    const { userId, token } = await setup(true);

    const response = await createSession(token, { cloud: true });

    expect(response.statusCode).toBe(201);
    expect(response.json().data.isCloud).toBe(true);
    expect(await countCreatedSessionsOn(userId, GATEWAY)).toBe(1);
    expect(await countCreatedSessionsOn(userId, LOCAL_MACHINE)).toBe(0);
  });

  it('POOL-I5: 带代理的请求（开了云端）也只落本地，本地满则「并发已满」而不是落云端', async () => {
    const firstUser = await setup(true);
    expect((await createSession(firstUser.token)).statusCode).toBe(201);

    const user = await createTestUser({ credits: 100 });
    await db('users').where({ id: user.id }).update({ allow_cloud: 1 });
    const { generateToken } = await import('../../src/utils/auth.js');
    const token = generateToken({ id: user.id, username: user.username, role: user.role });

    const response = await createSession(token, { proxy: 'http://192.0.2.9:8080' });

    // 本地机器被占满：带代理的会话不能落云端（云端做不了按会话代理），直接「并发已满」
    expect(response.statusCode).toBe(503);
    expect(await countCreatedSessionsOn(user.id, GATEWAY)).toBe(0);
    expect(await countCreatedSessionsOn(user.id, LOCAL_MACHINE)).toBe(0);
  });
});
