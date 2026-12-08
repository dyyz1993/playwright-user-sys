import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import type { FastifyInstance } from 'fastify';
import { buildManager } from '../../../../manager/app.js';
import { generateToken } from '../../../../utils/auth.js';
import { db, initDatabase } from '../../../../config/database.js';
import { UserModel } from '../../../../models/user.model.js';
import { UserRole, SessionStatus } from '../../../../shared/types/index.js';
import { hashPassword } from '../../../../utils/auth.js';
import { connectionManager } from '../../../../services/machine-grpc/index.js';

// graceful-shutdown 全局只能装一次进程信号处理器，它和这里要测的单条结束无关
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

/**
 * POST /api/admin/sessions/:id/release（单条结束会话）。
 * 用 buildManager + 真实 SQLite 库：状态机的 400 / 404 / 409 / 200 与回读口径都按真实数据断言。
 */
describe('console-api POST /api/admin/sessions/:id/release', () => {
  let app: FastifyInstance;
  let adminToken: string;
  let userToken: string;
  let userId: number;

  const PASSWORD = 'password123';
  const ADMIN_USERNAME = `b04_release_admin_${Date.now()}`;
  const USER_USERNAME = `b04_release_user_${Date.now()}`;
  const MACHINE_ID = `b04-release-machine-${Date.now()}`;

  const sessionIds: string[] = [];

  /** 插一条会话，返回会话 id */
  async function insertSession(
    overrides: Partial<{
      status: SessionStatus;
      machine_id: string | null;
      start_time: Date | null;
      end_time: Date | null;
      duration: number;
      credits_used: number;
    }> = {}
  ): Promise<string> {
    const id = randomUUID();
    sessionIds.push(id);
    await db('sessions').insert({
      id,
      user_id: userId,
      machine_id: overrides.machine_id !== undefined ? overrides.machine_id : MACHINE_ID,
      port: 3000,
      status: overrides.status ?? SessionStatus.CREATED,
      options: null,
      start_time: overrides.start_time ?? new Date(Date.now() - 60_000),
      end_time: overrides.end_time ?? null,
      duration: overrides.duration ?? 0,
      credits_used: overrides.credits_used ?? 0,
      created_at: new Date(),
      updated_at: new Date(),
    });
    return id;
  }

  async function release(id: string) {
    return app.inject({
      method: 'POST',
      url: `/api/admin/sessions/${id}/release`,
      headers: { cookie: `token=${adminToken}` },
    });
  }

  beforeAll(async () => {
    app = await buildManager();
    await initDatabase();
    await app.ready();

    const admin = await UserModel.create({
      username: ADMIN_USERNAME,
      password: await hashPassword(PASSWORD),
      role: UserRole.ADMIN,
    });
    adminToken = generateToken({ id: admin!.id, username: admin!.username, role: UserRole.ADMIN });

    const user = await UserModel.create({
      username: USER_USERNAME,
      password: await hashPassword(PASSWORD),
      role: UserRole.USER,
    });
    userId = user!.id;
    userToken = generateToken({ id: userId, username: user!.username, role: UserRole.USER });

    await db('machines').insert({
      id: MACHINE_ID,
      hostname: 'b04-release-machine',
      ip: '10.244.0.1',
      instance_count: 1,
      max_instances: 10,
      status: 'online',
      last_seen: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });

    vi.spyOn(connectionManager, 'closeBrowser').mockResolvedValue(undefined);
  });

  beforeEach(() => {
    vi.mocked(connectionManager.closeBrowser).mockClear();
  });

  afterAll(async () => {
    await db('sessions').where('user_id', userId).del();
    await db('machines').where({ id: MACHINE_ID }).del();
    await db('users').where('username', ADMIN_USERNAME).del();
    await db('users').where('username', USER_USERNAME).del();
    vi.restoreAllMocks();
    await app.close();
  });

  it('路径参数不是合法 UUID → 400', async () => {
    const res = await release('not-a-uuid');
    expect(res.statusCode).toBe(400);
    expect(res.json().success).toBe(false);
  });

  it('合法 UUID 但不存在 → 404「会话不存在」', async () => {
    const res = await release(randomUUID());
    expect(res.statusCode).toBe(404);
    expect(res.json()).toEqual({ success: false, error: '会话不存在' });
  });

  it('completed → 409 session_already_finished，库里的行不变', async () => {
    const id = await insertSession({
      status: SessionStatus.COMPLETED,
      end_time: new Date(Date.now() - 30_000),
      duration: 600,
      credits_used: 10,
    });

    const res = await release(id);
    expect(res.statusCode).toBe(409);
    expect(res.json()).toEqual({ success: false, error: 'session_already_finished' });

    const row = await db('sessions').where({ id }).first();
    expect(row.status).toBe(SessionStatus.COMPLETED);
    expect(vi.mocked(connectionManager.closeBrowser)).not.toHaveBeenCalled();
  });

  it('expired → 409 session_already_finished', async () => {
    const id = await insertSession({ status: SessionStatus.EXPIRED, duration: 300 });

    const res = await release(id);
    expect(res.statusCode).toBe(409);
    expect(res.json().error).toBe('session_already_finished');
  });

  it('created 的会话结束：通知机器释放 → 结算为 disconnected → 返回回读的 status 和 end_time', async () => {
    const id = await insertSession({ status: SessionStatus.CREATED });

    const res = await release(id);
    expect(res.statusCode).toBe(200);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.id).toBe(id);
    // status 是回读的值：结算后的 disconnected，不是步骤 1 读到的 created
    expect(body.data.status).toBe(SessionStatus.DISCONNECTED);
    expect(body.data.end_time).toBeTruthy();

    expect(vi.mocked(connectionManager.closeBrowser)).toHaveBeenCalledWith(MACHINE_ID, id);

    const row = await db('sessions').where({ id }).first();
    expect(row.status).toBe(SessionStatus.DISCONNECTED);
    expect(row.end_time).not.toBeNull();
    expect(new Date(body.data.end_time).getTime()).toBe(new Date(row.end_time).getTime());
  });

  it('connected 的会话结束 → 200，结算为 disconnected', async () => {
    const id = await insertSession({ status: SessionStatus.CONNECTED });

    const res = await release(id);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe(SessionStatus.DISCONNECTED);

    const row = await db('sessions').where({ id }).first();
    expect(row.status).toBe(SessionStatus.DISCONNECTED);
  });

  it('disconnected 的会话：关浏览器但不重复结算，状态不变、end_time 不变', async () => {
    const id = await insertSession({ status: SessionStatus.DISCONNECTED });

    const res = await release(id);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe(SessionStatus.DISCONNECTED);
    expect(vi.mocked(connectionManager.closeBrowser)).toHaveBeenCalledWith(MACHINE_ID, id);

    const row = await db('sessions').where({ id }).first();
    expect(row.status).toBe(SessionStatus.DISCONNECTED);
    expect(row.end_time).toBeNull();
  });

  it('error 的会话：关浏览器，状态保持 error', async () => {
    const id = await insertSession({ status: SessionStatus.ERROR });

    const res = await release(id);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe(SessionStatus.ERROR);
    expect(vi.mocked(connectionManager.closeBrowser)).toHaveBeenCalledWith(MACHINE_ID, id);

    const row = await db('sessions').where({ id }).first();
    expect(row.status).toBe(SessionStatus.ERROR);
    expect(row.end_time).toBeNull();
  });

  it('没有机器的会话结束：不通知机器，结算为 disconnected', async () => {
    const id = await insertSession({ status: SessionStatus.CREATED, machine_id: null });

    const res = await release(id);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe(SessionStatus.DISCONNECTED);
    expect(vi.mocked(connectionManager.closeBrowser)).not.toHaveBeenCalled();

    const row = await db('sessions').where({ id }).first();
    expect(row.status).toBe(SessionStatus.DISCONNECTED);
    expect(row.end_time).not.toBeNull();
  });

  it('机器释放失败也继续结算（尽力而为）', async () => {
    vi.mocked(connectionManager.closeBrowser).mockRejectedValueOnce(new Error('机器不在线'));
    const id = await insertSession({ status: SessionStatus.CREATED });

    const res = await release(id);
    expect(res.statusCode).toBe(200);
    expect(res.json().data.status).toBe(SessionStatus.DISCONNECTED);

    const row = await db('sessions').where({ id }).first();
    expect(row.status).toBe(SessionStatus.DISCONNECTED);
    expect(row.end_time).not.toBeNull();
  });

  it('非管理员 → 403；未登录 → 401', async () => {
    const id = await insertSession({ status: SessionStatus.CREATED });

    const forbidden = await app.inject({
      method: 'POST',
      url: `/api/admin/sessions/${id}/release`,
      headers: { cookie: `token=${userToken}` },
    });
    expect(forbidden.statusCode).toBe(403);

    const unauthorized = await app.inject({ method: 'POST', url: `/api/admin/sessions/${id}/release` });
    expect(unauthorized.statusCode).toBe(401);
  });

  it('批量结束的行为不动：completed 的会话照旧被算进 released、状态不变', async () => {
    const id = await insertSession({ status: SessionStatus.COMPLETED, duration: 100, credits_used: 2 });

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/sessions/batch-release',
      headers: { cookie: `token=${adminToken}` },
      payload: { sessionIds: [id] },
    });
    expect(res.statusCode).toBe(200);
    expect(res.json().data.released).toContain(id);

    const row = await db('sessions').where({ id }).first();
    expect(row.status).toBe(SessionStatus.COMPLETED);
  });
});
