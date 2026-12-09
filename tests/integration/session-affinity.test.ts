/**
 * 会话亲和集成测试（PR feat/session-affinity）
 *
 * 真实管理端（buildManager：路由 / 鉴权 / schema 全真）+ 真实数据库
 * （CI 集成矩阵为 MySQL 8.0 / 5.7，本地 sqlite 也能跑）+ mock 掉 gRPC 层
 * （亲和验证的是「调度决策落在哪台机器」，不需要真浏览器；launchBrowser 回假端点）。
 *
 * 机器落点规则（与实现一致）：
 * - 没有登录态线索或亲和关闭 → 按负载分配（两台空机器按 id 升序选 aff-machine-a）
 * - sharedUserData 会话且该用户无活跃共享会话 → 回到最近一次共享会话的机器
 * - 修订规则（2026-12-09）：该用户有活跃共享会话 → 不做亲和（避免确定撞 SHARED_SESSION_EXISTS）
 * - storageStatePath 会话 → 回到最近用同一路径的机器（不受活跃共享会话影响）
 * - 目标机器不在线 → 回退按负载分配，请求照常成功
 */
import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

// gRPC 层整体 mock：getAllConnectedMachines 决定「哪些机器在线」，launchBrowser 回假端点
vi.mock('../../src/services/machine-grpc/index.js', () => ({
  connectionManager: {
    getAllConnectedMachines: vi.fn((): string[] => []),
    getActiveConnections: vi.fn(() => 0),
    isConnected: vi.fn(() => true),
    launchBrowser: vi.fn(async () => ({
      browser_ws_endpoint: 'ws://127.0.0.1:9222/devtools/browser/affinity-integration-test',
      port: 9222,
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

const MACHINE_A = 'aff-machine-a';
const MACHINE_B = 'aff-machine-b';

describe('会话亲和集成测试', () => {
  let db: any;
  let app: FastifyInstance;
  let createTestUser: any;
  let SessionStatus: any;

  /**
   * 用应用自己的连接清表（dialect 无关：sqlite 用 del、MySQL 也支持 del）。
   * 不用 tests/helpers 的 clearTables——它是 MySQL 专用的（SET FOREIGN_KEY_CHECKS + 独立 mysql2 连接），
   * 本地 sqlite 跑不了。
   */
  const clearCoreTables = async (): Promise<void> => {
    await db('sessions').del();
    await db('credit_history').del();
    await db('webhook_events').del();
    await db('users').del();
    await db('machines').del();
  };

  const seedMachine = async (id: string): Promise<void> => {
    await db('machines').insert({
      id,
      hostname: `host-${id}`,
      ip: '127.0.0.1',
      instance_count: 0,
      max_instances: 10,
      status: 'online',
      last_seen: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
  };

  const seedPastSession = async (userId: number, machineId: string | null, options: unknown, minutesAgo: number) => {
    await db('sessions').insert({
      id: `affinity-it-${Date.now()}-${Math.floor(Math.random() * 1e9)}`,
      user_id: userId,
      machine_id: machineId,
      status: SessionStatus.DISCONNECTED,
      options: typeof options === 'string' ? options : JSON.stringify(options),
      created_at: new Date(Date.now() - minutesAgo * 60 * 1000),
      updated_at: new Date(Date.now() - minutesAgo * 60 * 1000),
    });
  };

  /** 建一个带点数的用户 + 登录令牌，注册两台在线空机器，mock 两台都在线 */
  const setupUserAndMachines = async (): Promise<{ userId: number; token: string }> => {
    const user = await createTestUser({ credits: 100 });
    const { generateToken } = await import('../../src/utils/auth.js');
    const token = generateToken({ id: user.id, username: user.username, role: user.role });

    await seedMachine(MACHINE_A);
    await seedMachine(MACHINE_B);

    const grpcModule = await import('../../src/services/machine-grpc/index.js');
    vi.mocked(grpcModule.connectionManager.getAllConnectedMachines).mockReturnValue([MACHINE_A, MACHINE_B]);

    return { userId: user.id, token };
  };

  const createSession = async (token: string, payload: Record<string, unknown>) => {
    return app.inject({
      method: 'POST',
      url: '/api/sessions',
      headers: { authorization: `Bearer ${token}` },
      payload,
    });
  };

  /**
   * 统计该用户落在某台机器上的 created 会话数。
   * 不用「created_at 最新的行」做断言：MySQL 的时间戳是秒级精度，断言目标和同一秒插入的
   * 种子行（活跃共享会话）会打平，MySQL 里取哪行不确定（本地 sqlite 毫秒精度掩盖了这个问题）。
   * 新建会话的 status 一定是 created，按 status + machine 计数是确定性的。
   */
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

  it('AFF-I1: 修订规则——该用户有活跃共享会话时，新的共享会话不做亲和，按负载分配', async () => {
    const { userId, token } = await setupUserAndMachines();
    // 活跃共享会话在 machine-b；若无修订规则，亲和会把它钉回 machine-b
    await db('sessions').insert({
      id: 'affinity-it-active-shared',
      user_id: userId,
      machine_id: MACHINE_B,
      status: SessionStatus.CONNECTED,
      options: JSON.stringify({ sharedUserData: true }),
      created_at: new Date(),
      updated_at: new Date(),
    });

    const response = await createSession(token, { sharedUserData: true });

    expect(response.statusCode).toBe(201);
    // 负载分配的落点：两台空机器实例数平局按 id 升序 → machine-a（不是活跃会话所在的 machine-b）
    expect(await countCreatedSessionsOn(userId, MACHINE_A)).toBe(1);
    expect(await countCreatedSessionsOn(userId, MACHINE_B)).toBe(0);
  });

  it('AFF-I2: 最近一次共享会话在 machine-b → 新共享会话回到 machine-b', async () => {
    const { userId, token } = await setupUserAndMachines();
    await seedPastSession(userId, MACHINE_B, { sharedUserData: true }, 30);
    await seedPastSession(userId, MACHINE_A, { userAgent: 'plain' }, 10);

    const response = await createSession(token, { sharedUserData: true });

    expect(response.statusCode).toBe(201);
    expect(await countCreatedSessionsOn(userId, MACHINE_B)).toBe(1);
  });

  it('AFF-I3: storageStatePath 会话回到最近用同一路径的机器（不受活跃共享会话影响）', async () => {
    const { userId, token } = await setupUserAndMachines();
    // 活跃共享会话在 machine-a（默认负载分配也会选 machine-a，保证红状态一定落在 machine-a）
    await db('sessions').insert({
      id: 'affinity-it-active-shared',
      user_id: userId,
      machine_id: MACHINE_A,
      status: SessionStatus.CONNECTED,
      options: JSON.stringify({ sharedUserData: true }),
      created_at: new Date(),
      updated_at: new Date(),
    });
    // 同路径的历史会话在 machine-b → storageStatePath 亲和应回到 machine-b
    await seedPastSession(userId, MACHINE_B, { storageStatePath: '/tmp/affinity-fake-state.json' }, 30);

    const response = await createSession(token, { storageStatePath: '/tmp/affinity-fake-state.json' });

    expect(response.statusCode).toBe(201);
    expect(await countCreatedSessionsOn(userId, MACHINE_B)).toBe(1);
  });

  it('AFF-I4: 目标机器不在线 → 回退按负载分配，请求照常成功', async () => {
    const { userId, token } = await setupUserAndMachines();
    await seedPastSession(userId, MACHINE_B, { sharedUserData: true }, 30);

    const grpcModule = await import('../../src/services/machine-grpc/index.js');
    vi.mocked(grpcModule.connectionManager.getAllConnectedMachines).mockReturnValue([MACHINE_A]);

    const response = await createSession(token, { sharedUserData: true });

    expect(response.statusCode).toBe(201);
    expect(await countCreatedSessionsOn(userId, MACHINE_A)).toBe(1);
    expect(await countCreatedSessionsOn(userId, MACHINE_B)).toBe(0);
  });

  it('AFF-I5: 无登录态线索的会话不亲和，按负载分配', async () => {
    const { userId, token } = await setupUserAndMachines();
    await seedPastSession(userId, MACHINE_B, { sharedUserData: true }, 30);

    const response = await createSession(token, { viewport: { width: 1280, height: 800 } });

    expect(response.statusCode).toBe(201);
    expect(await countCreatedSessionsOn(userId, MACHINE_A)).toBe(1);
    expect(await countCreatedSessionsOn(userId, MACHINE_B)).toBe(0);
  });

  it('AFF-I6: 混用用户——30 条更新的非共享会话行之后，仍能推断到早期的共享会话机器', async () => {
    const { userId, token } = await setupUserAndMachines();
    // 30 条更新的非共享行把旧实现的「最近 20 条」窗口填满（都是 machine-a），
    // 共享目录其实在 machine-b——SQL 字段名粗筛必须把它捞出来
    for (let i = 0; i < 30; i++) {
      await seedPastSession(userId, MACHINE_A, { userAgent: `plain-${i}` }, 60 + i);
    }
    await seedPastSession(userId, MACHINE_B, { sharedUserData: true }, 90);

    const response = await createSession(token, { sharedUserData: true });

    expect(response.statusCode).toBe(201);
    expect(await countCreatedSessionsOn(userId, MACHINE_B)).toBe(1);
    expect(await countCreatedSessionsOn(userId, MACHINE_A)).toBe(0);
  });
});
