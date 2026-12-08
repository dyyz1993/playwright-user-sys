import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildManager } from '../../../../manager/app.js';
import { generateToken } from '../../../../utils/auth.js';
import { db, initDatabase } from '../../../../config/database.js';
import { UserModel } from '../../../../models/user.model.js';
import { MachineModel } from '../../../../models/machine.model.js';
import { UserRole } from '../../../../shared/types/index.js';
import { hashPassword } from '../../../../utils/auth.js';

// graceful-shutdown 全局只能装一次进程信号处理器，它和这里要测的机器接口无关
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

/**
 * 管理员新增机器的初始状态（B-04 七处改动之 2）与 IP 冲突 409。
 * 用 buildManager + 真实 SQLite 库，走真实的鉴权与业务服务。
 */
describe('POST /api/admin/machines（管理员新增机器）', () => {
  let app: FastifyInstance;
  let adminToken: string;

  const ADMIN_USERNAME = `b04_machine_create_admin_${Date.now()}`;
  // 本文件专用 IP 段，避免与单测库里其他用例的机器冲突
  const IP_BASE = '10.241.0.';

  beforeAll(async () => {
    app = await buildManager();
    await initDatabase();
    await app.ready();

    const admin = await UserModel.create({
      username: ADMIN_USERNAME,
      password: await hashPassword('password123'),
      role: UserRole.ADMIN,
    });
    adminToken = generateToken({ id: admin!.id, username: admin!.username, role: UserRole.ADMIN });
  });

  afterAll(async () => {
    // 只清理本文件造的数据：主机名前缀匹配 + 本文件 IP 段
    await db('machines').where('hostname', 'like', `b04-create-%`).del();
    await db('operation_logs').where('action', '添加机器').del();
    await db('users').where('username', ADMIN_USERNAME).del();
    await app.close();
  });

  it('新增机器：201，初始状态是 offline，响应里带生成的 UUID id', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/machines',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { hostname: 'b04-create-offline', ip: `${IP_BASE}1`, maxInstances: 5 },
    });

    expect(res.statusCode).toBe(201);
    const body = res.json();
    expect(body.success).toBe(true);
    expect(body.data.id).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/);
    expect(body.data.status).toBe('offline');

    const row = await db('machines').where({ id: body.data.id }).first();
    expect(row.status).toBe('offline');
  });

  it('IP 已被占用 → 409', async () => {
    const first = await app.inject({
      method: 'POST',
      url: '/api/admin/machines',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { hostname: 'b04-create-first', ip: `${IP_BASE}2` },
    });
    expect(first.statusCode).toBe(201);

    const second = await app.inject({
      method: 'POST',
      url: '/api/admin/machines',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { hostname: 'b04-create-second', ip: `${IP_BASE}2` },
    });
    expect(second.statusCode).toBe(409);
    expect(second.json().success).toBe(false);
    expect(second.json().error).toContain('已存在');
  });

  it('入参不合法（IP 格式错误）→ 400', async () => {
    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/machines',
      headers: { authorization: `Bearer ${adminToken}` },
      payload: { hostname: 'b04-create-bad', ip: 'not-an-ip' },
    });
    expect(res.statusCode).toBe(400);
    expect(res.json().success).toBe(false);
  });

  it('非管理员 → 403', async () => {
    const user = await UserModel.create({
      username: `b04_machine_create_user_${Date.now()}`,
      password: await hashPassword('password123'),
      role: UserRole.USER,
    });
    const userToken = generateToken({ id: user!.id, username: user!.username, role: UserRole.USER });

    const res = await app.inject({
      method: 'POST',
      url: '/api/admin/machines',
      headers: { authorization: `Bearer ${userToken}` },
      payload: { hostname: 'b04-create-forbidden', ip: `${IP_BASE}3` },
    });
    expect(res.statusCode).toBe(403);

    await db('users').where({ id: user!.id }).del();
  });

  it('机器端自注册的新记录仍然是 online（只有管理员新增才落 offline）', async () => {
    const registered = await MachineModel.register({
      id: `b04-register-online-${Date.now()}`,
      hostname: 'b04-register-online',
      ip: `${IP_BASE}4`,
    });
    expect(registered!.status).toBe('online');

    await db('machines').where({ id: registered!.id }).del();
  });
});
