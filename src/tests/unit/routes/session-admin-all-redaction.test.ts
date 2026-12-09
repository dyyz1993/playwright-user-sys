import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import type { FastifyInstance } from 'fastify';
import { buildManager } from '../../../manager/app.js';
import { generateToken, hashPassword } from '../../../utils/auth.js';
import { db, initDatabase } from '../../../config/database.js';
import { UserModel } from '../../../models/user.model.js';
import { UserRole, SessionStatus } from '../../../shared/types/index.js';

// graceful-shutdown 全局只能装一次进程信号处理器，它和这里要测的会话列表无关（写法同 machine-sessions-query.test.ts）
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

// 内存态不参与这条接口，但 buildManager 的模块图会引用 memoryStore：mock 掉避免起真实清理定时器
vi.mock('../../../services/memory-store.service.js', () => ({
  memoryStore: {
    getMachine: () => undefined,
    getAllMachines: () => [],
    getAllSessions: () => [],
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
 * GET /api/sessions/admin/all（管理员 JWT）绕过了 admin-session.service 的 listSessions，
 * 直接走 SessionModel.findAll 返回行。2026-12-08 热修（#132）定的规矩是管理端读接口不回传
 * 登录态（options.storageState / cookies / localStorage 是明文登录凭据），这条接口必须同样打码。
 */
describe('GET /api/sessions/admin/all 不回传登录态（与 #132 一致）', () => {
  let app: FastifyInstance;
  let adminToken: string;
  let userId: number;
  const TS = Date.now();
  const MACHINE_ID = `redact-admin-all-${TS}`;
  const sessionId = `redact-admin-all-session-${TS}`;
  const dbSessionIds: string[] = [sessionId];

  async function getAdminAll(query = '') {
    const res = await app.inject({
      method: 'GET',
      url: `/api/sessions/admin/all${query}`,
      headers: { authorization: `Bearer ${adminToken}` },
    });
    if (res.statusCode !== 200) console.log('ADMIN ALL PAYLOAD:', res.payload);
    return res;
  }

  beforeAll(async () => {
    app = await buildManager();
    await initDatabase();
    await app.ready();

    const admin = await UserModel.create({
      username: `redact_admin_${TS}`,
      password: await hashPassword('password123'),
      role: UserRole.ADMIN,
    });
    adminToken = generateToken({ id: admin!.id, username: admin!.username, role: UserRole.ADMIN });

    const user = await UserModel.create({
      username: `redact_user_${TS}`,
      password: await hashPassword('password123'),
      role: UserRole.USER,
    });
    userId = user!.id;

    await db('machines').insert({
      id: MACHINE_ID,
      hostname: 'redact-admin-all-machine',
      ip: '10.246.0.2',
      instance_count: 0,
      max_instances: 10,
      status: 'offline',
      last_seen: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
  });

  beforeEach(async () => {
    await db('sessions').where({ machine_id: MACHINE_ID }).del();
  });

  afterAll(async () => {
    await db('sessions').whereIn('id', dbSessionIds).del();
    await db('machines').where({ id: MACHINE_ID }).del();
    await db('users').where('username', 'like', `redact_%_${TS}`).del();
    await app.close();
  });

  it('options 里的 storageState / cookies / localStorage 被删掉，viewport 保留', async () => {
    const startTime = new Date(Date.now() - 5 * 60_000);
    await db('sessions').insert({
      id: sessionId,
      user_id: userId,
      machine_id: MACHINE_ID,
      port: 3000,
      status: SessionStatus.CONNECTED,
      options: JSON.stringify({
        viewport: { width: 1280, height: 720 },
        storageState: { cookies: [{ name: 'sid', value: 'secret-token', domain: 'example.com', path: '/' }] },
        cookies: { sid: 'secret-token' },
        localStorage: { token: 'secret-token' },
      }),
      start_time: startTime,
      created_at: startTime,
      updated_at: startTime,
    });

    const res = await getAdminAll('?limit=100');
    expect(res.statusCode, `期望 200，实际 payload: ${res.payload}`).toBe(200);
    const payload = res.json().data as { items: Array<{ id: string; options: Record<string, unknown> | null }> };
    const item = payload.items.find((session) => session.id === sessionId);
    expect(item, '刚插入的会话应在列表里').toBeDefined();
    const options = item?.options ?? {};
    expect(options).not.toHaveProperty('storageState');
    expect(options).not.toHaveProperty('cookies');
    expect(options).not.toHaveProperty('localStorage');
    expect(options).toHaveProperty('viewport', { width: 1280, height: 720 });
  });
});
