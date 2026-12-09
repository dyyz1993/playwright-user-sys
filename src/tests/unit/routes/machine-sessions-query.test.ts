import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import type { FastifyInstance } from 'fastify';
import { buildManager } from '../../../manager/app.js';
import { generateToken } from '../../../utils/auth.js';
import { db, initDatabase } from '../../../config/database.js';
import { UserModel } from '../../../models/user.model.js';
import { UserRole, SessionStatus } from '../../../shared/types/index.js';
import { hashPassword } from '../../../utils/auth.js';

// graceful-shutdown 全局只能装一次进程信号处理器，它和这里要测的机器会话列表无关
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

// 内存态由本文件控制：memory 路径与 DB 路径分开断言
const memoryState = vi.hoisted(() => ({
  machines: new Map<string, unknown>(),
  sessions: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../../services/memory-store.service.js', () => ({
  memoryStore: {
    getMachine: (id: string) => memoryState.machines.get(id),
    getAllMachines: () => Array.from(memoryState.machines.values()),
    getAllSessions: () => memoryState.sessions,
    getOnlineMachines: () => [],
    removeMachine: vi.fn(),
    addSession: vi.fn(),
    removeSession: vi.fn(),
    updateSessionStatus: vi.fn(),
    loadInitialData: vi.fn(),
  },
  MemoryStoreService: { getInstance: vi.fn() },
  default: {
    getMachine: () => undefined,
    getAllMachines: () => [],
    getAllSessions: () => [],
    getOnlineMachines: () => [],
  },
}));

/**
 * GET /api/machines/:id/sessions 的可选参数（B-04 七处改动之 6）：
 * ?status=active（= created + connected）与 ?limit（1..100，取最近）。不带参数时行为不变。
 */
describe('GET /api/machines/:id/sessions 的 status / limit 参数', () => {
  let app: FastifyInstance;
  let adminToken: string;

  const PASSWORD = 'password123';
  const TS = Date.now();
  const MACHINE_ID = `b04-msessions-${TS}`;
  let userId: number;
  const dbSessionIds: string[] = [];

  async function insertDbSession(status: SessionStatus, minutesAgo: number) {
    const id = randomUUID();
    dbSessionIds.push(id);
    const startTime = new Date(Date.now() - minutesAgo * 60_000);
    await db('sessions').insert({
      id,
      user_id: userId,
      machine_id: MACHINE_ID,
      port: 3000,
      status,
      options: null,
      start_time: startTime,
      created_at: startTime,
      updated_at: startTime,
    });
    return id;
  }

  async function getSessions(query = '') {
    const res = await app.inject({
      method: 'GET',
      url: `/api/machines/${MACHINE_ID}/sessions${query}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    if (res.statusCode !== 200) console.log('MSESSIONS PAYLOAD:', res.payload);
    return res;
  }

  beforeAll(async () => {
    app = await buildManager();
    await initDatabase();
    await app.ready();

    const admin = await UserModel.create({
      username: `b04_msessions_admin_${TS}`,
      password: await hashPassword(PASSWORD),
      role: UserRole.ADMIN,
    });
    adminToken = generateToken({ id: admin!.id, username: admin!.username, role: UserRole.ADMIN });

    const user = await UserModel.create({
      username: `b04_msessions_user_${TS}`,
      password: await hashPassword(PASSWORD),
      role: UserRole.USER,
    });
    userId = user!.id;

    await db('machines').insert({
      id: MACHINE_ID,
      hostname: 'b04-msessions-machine',
      ip: '10.246.0.1',
      instance_count: 0,
      max_instances: 10,
      status: 'offline',
      last_seen: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
  });

  beforeEach(async () => {
    memoryState.machines.clear();
    memoryState.sessions = [];
    // 各用例都往同一台机器插会话：先清掉上一条用例的，断言「恰好这几条」才成立
    await db('sessions').where({ machine_id: MACHINE_ID }).del();
    dbSessionIds.length = 0;
  });

  afterAll(async () => {
    await db('sessions').whereIn('id', dbSessionIds).del();
    await db('machines').where({ id: MACHINE_ID }).del();
    await db('users').where('username', `like`, `b04_msessions_%`).del();
    await app.close();
  });

  it('?status=active&limit=50 只返回最近的进行中会话（DB 路径，按 created_at 倒序）', async () => {
    const active1 = await insertDbSession(SessionStatus.CONNECTED, 10);
    const ended = await insertDbSession(SessionStatus.DISCONNECTED, 20);
    const active2 = await insertDbSession(SessionStatus.CREATED, 30);

    const res = await getSessions('?status=active&limit=50');
    expect(res.statusCode).toBe(200);
    const payload = res.json().data as Array<{ id: string; status: string }>;
    expect(payload.map((item) => item.id)).toEqual([active1, active2]); // 最近在前，ended 被滤掉
    expect(payload.every((item) => ['created', 'connected'].includes(item.status))).toBe(true);
    expect(payload.map((item) => item.id)).not.toContain(ended);
  });

  it('?status=active 不带 limit 时返回全部进行中会话', async () => {
    const active1 = await insertDbSession(SessionStatus.CONNECTED, 10);
    await insertDbSession(SessionStatus.ERROR, 15);
    const active2 = await insertDbSession(SessionStatus.CREATED, 20);

    const res = await getSessions('?status=active');
    expect(res.statusCode).toBe(200);
    const payload = res.json().data as Array<{ id: string }>;
    // connected 和 created 都是进行中；不带 limit 时保持原有行为（不排序）
    expect(payload.map((item) => item.id).sort()).toEqual([active1, active2].sort());
    expect(payload.map((item) => item.id)).not.toContain(dbSessionIds[1]);
  });

  it('limit 只取最近的 N 条（DB 路径）', async () => {
    const oldest = await insertDbSession(SessionStatus.CONNECTED, 30);
    await insertDbSession(SessionStatus.CONNECTED, 20);
    const newest = await insertDbSession(SessionStatus.CREATED, 10);

    const res = await getSessions('?limit=2');
    expect(res.statusCode).toBe(200);
    const payload = res.json().data as Array<{ id: string }>;
    expect(payload.map((item) => item.id)).toEqual([newest, dbSessionIds[1]]);
    expect(payload.map((item) => item.id)).not.toContain(oldest);
  });

  it('不带参数时行为不变：返回该机器全部会话', async () => {
    const s1 = await insertDbSession(SessionStatus.CONNECTED, 10);
    const s2 = await insertDbSession(SessionStatus.DISCONNECTED, 20);
    const s3 = await insertDbSession(SessionStatus.ERROR, 30);

    const res = await getSessions();
    expect(res.statusCode).toBe(200);
    const payload = res.json().data as Array<{ id: string }>;
    expect(payload.map((item) => item.id).sort()).toEqual([s1, s2, s3].sort());
  });

  // 线上 SessionRealTimeStatus 的真实形态（src/services/memory-store/types.ts）：
  // 内存里的实时状态只有这几个字段，没有 end_time / disconnected_at / created_at / updated_at
  const realtimeMemorySession = (id: string, status: SessionStatus, minutesAgo: number) => ({
    id,
    user_id: userId,
    machine_id: MACHINE_ID,
    status,
    start_time: new Date(Date.now() - minutesAgo * 60_000),
    last_activity: new Date(),
    port: 3000,
  });

  it('线上 500 回归：内存里是实时状态形态（缺 end_time 等）时仍 200，返回的是库里的会话', async () => {
    memoryState.machines.set(MACHINE_ID, { id: MACHINE_ID, hostname: 'mem', status: 'online' });
    memoryState.sessions = [realtimeMemorySession('mem-realtime-active', SessionStatus.CONNECTED, 3)];
    const dbActive = await insertDbSession(SessionStatus.CONNECTED, 5);

    // 线上管理台机器抽屉的请求形态；修复前这里把内存对象直接当响应返回，
    // 路由的 200 响应 schema 要求 end_time 等完整字段，序列化阶段就抛 "end_time" is required! → 500
    const res = await getSessions('?status=active&limit=50');
    expect(res.statusCode, `期望 200，实际 payload: ${res.payload}`).toBe(200);
    const payload = res.json().data as Array<Record<string, unknown>>;
    // 返回的是库里的会话（字段齐全），不是内存里的实时状态对象
    expect(payload.map((item) => item.id)).toEqual([dbActive]);
    expect(payload.map((item) => item.id)).not.toContain('mem-realtime-active');
    expect(payload[0]).toHaveProperty('end_time');
    expect(payload[0]).toHaveProperty('created_at');
    expect(payload[0]).toHaveProperty('updated_at');
  });

  it('管理端不回传登录态：options 里的 storageState / cookies / localStorage 被删掉，viewport 保留', async () => {
    // 与 #132 一致的规矩：管理端读接口不回传明文登录凭据。机器上的活跃会话在库里带完整
    // options（storageState / cookies / localStorage 是创建时的登录态），这条接口必须打码。
    const id = randomUUID();
    dbSessionIds.push(id);
    const startTime = new Date(Date.now() - 5 * 60_000);
    await db('sessions').insert({
      id,
      user_id: userId,
      machine_id: MACHINE_ID,
      port: 3000,
      status: SessionStatus.CONNECTED,
      options: JSON.stringify({
        viewport: { width: 1280, height: 720 },
        timezone: 'Asia/Shanghai',
        storageState: { cookies: [{ name: 'sid', value: 'secret-token', domain: 'example.com', path: '/' }] },
        cookies: { sid: 'secret-token' },
        localStorage: { token: 'secret-token' },
      }),
      start_time: startTime,
      created_at: startTime,
      updated_at: startTime,
    });
    memoryState.sessions = []; // 走数据库路径

    const res = await getSessions('?status=active&limit=50');
    expect(res.statusCode, `期望 200，实际 payload: ${res.payload}`).toBe(200);
    const payload = res.json().data as Array<{ id: string; options: Record<string, unknown> | null }>;
    const item = payload.find((session) => session.id === id);
    expect(item, '刚插入的活跃会话应在响应里').toBeDefined();
    const options = item?.options ?? {};
    expect(options).not.toHaveProperty('storageState');
    expect(options).not.toHaveProperty('cookies');
    expect(options).not.toHaveProperty('localStorage');
    expect(options).toHaveProperty('viewport', { width: 1280, height: 720 });
    expect(options).toHaveProperty('timezone', 'Asia/Shanghai');
  });

  it('内存里有会话但库里没有 → 返回空数组（不再把内存对象当响应）', async () => {
    memoryState.machines.set(MACHINE_ID, { id: MACHINE_ID, hostname: 'mem', status: 'online' });
    memoryState.sessions = [
      realtimeMemorySession('mem-only-active', SessionStatus.CREATED, 1),
      realtimeMemorySession('mem-only-connected', SessionStatus.CONNECTED, 2),
    ];

    const res = await getSessions('?status=active&limit=50');
    expect(res.statusCode, `期望 200，实际 payload: ${res.payload}`).toBe(200);
    expect(res.json().data).toEqual([]);
  });

  it('入参不合法：status 只认 active；limit 越界 → 400', async () => {
    const badStatus = await getSessions('?status=ended');
    expect(badStatus.statusCode).toBe(400);

    const zeroLimit = await getSessions('?limit=0');
    expect(zeroLimit.statusCode).toBe(400);

    const overLimit = await getSessions('?limit=101');
    expect(overLimit.statusCode).toBe(400);

    const notNumber = await getSessions('?limit=abc');
    expect(notNumber.statusCode).toBe(400);
  });

  it('机器不存在 → 404', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/machines/b04-no-such-machine/sessions`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    expect(res.statusCode).toBe(404);
  });

  it('非管理员 → 403；未登录 → 401', async () => {
    const user = await UserModel.create({
      username: `b04_msessions_plain_${TS}`,
      password: await hashPassword(PASSWORD),
      role: UserRole.USER,
    });
    const userToken = generateToken({ id: user!.id, username: user!.username, role: UserRole.USER });

    const forbidden = await app.inject({
      method: 'GET',
      url: `/api/machines/${MACHINE_ID}/sessions`,
      headers: { authorization: `Bearer ${userToken}` },
    });
    expect(forbidden.statusCode).toBe(403);

    const unauthorized = await app.inject({ method: 'GET', url: `/api/machines/${MACHINE_ID}/sessions` });
    expect(unauthorized.statusCode).toBe(401);

    await db('users').where({ id: user!.id }).del();
  });
});
