import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'crypto';
import type { FastifyInstance } from 'fastify';
import { buildManager } from '../../../../manager/app.js';
import { generateToken } from '../../../../utils/auth.js';
import { db, initDatabase } from '../../../../config/database.js';
import { UserModel } from '../../../../models/user.model.js';
import { UserRole, SessionStatus } from '../../../../shared/types/index.js';
import { hashPassword } from '../../../../utils/auth.js';

// graceful-shutdown 全局只能装一次进程信号处理器，它和这里要测的会话列表无关
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

/**
 * GET /api/admin/sessions（列表 search / machineId）与 4 个补字段（username、machine_name、machine_ip、machine_proxy_port）。
 * 用 buildManager + 真实 SQLite 库断言。
 */
describe('console-api GET /api/admin/sessions（补字段与筛选参数）', () => {
  let app: FastifyInstance;
  let adminToken: string;

  const PASSWORD = 'password123';
  const TS = Date.now();
  const ADMIN_USERNAME = `b04_sesslist_admin_${TS}`;
  const ZHANG_USERNAME = `b04_sesslist_张三_${TS}`;
  const ZHANG_EMAIL = `zhangsan_${TS}@test.example`;
  const WANG_USERNAME = `b04_sesslist_wang_${TS}`;
  const DEL_USERNAME = `b04_sesslist_deleted_${TS}`;

  const MACHINE1 = `b04-sesslist-m1-${TS}`;
  const MACHINE2 = `b04-sesslist-m2-${TS}`;

  let zhangId: number;
  let wangId: number;
  let createdUserIds: number[] = [];
  let s1 = ''; // 张三 + 机器1 + created
  let s2 = ''; // 张三 + 无机器 + connected
  let s3 = ''; // 王五 + 机器1 + disconnected
  let s4 = ''; // 被删用户 + 机器2 + error
  let s5 = ''; // 张三 + 机器2 + completed

  async function insertSession(
    userIdNum: number,
    machineId: string | null,
    status: SessionStatus,
    overrides: Partial<{ updated_at: Date; created_at: Date }> = {}
  ): Promise<string> {
    const id = randomUUID();
    await db('sessions').insert({
      id,
      user_id: userIdNum,
      machine_id: machineId,
      port: 3000,
      status,
      options: null,
      start_time: new Date(),
      created_at: overrides.created_at ?? new Date(),
      updated_at: overrides.updated_at ?? new Date(),
    });
    return id;
  }

  async function listSessions(query: string) {
    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/sessions${query}`,
      headers: { cookie: `token=${adminToken}` },
    });
    expect(res.statusCode, `查询 ${query} 应该成功：${res.payload}`).toBe(200);
    return res.json().data as {
      items: Array<Record<string, unknown>>;
      total: number;
      page: number;
      limit: number;
      totalPages: number;
    };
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

    const zhang = await UserModel.create({
      username: ZHANG_USERNAME,
      password: await hashPassword(PASSWORD),
      email: ZHANG_EMAIL,
      role: UserRole.USER,
    });
    zhangId = zhang!.id;
    const wang = await UserModel.create({
      username: WANG_USERNAME,
      password: await hashPassword(PASSWORD),
      role: UserRole.USER,
    });
    wangId = wang!.id;
    const doomed = await UserModel.create({
      username: DEL_USERNAME,
      password: await hashPassword(PASSWORD),
      role: UserRole.USER,
    });
    createdUserIds = [zhangId, wangId, doomed!.id];

    await db('machines').insert({
      id: MACHINE1,
      hostname: 'b04-sesslist-machine-one',
      ip: '10.245.0.1',
      proxy_port: 8080,
      instance_count: 1,
      max_instances: 10,
      status: 'online',
      last_seen: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    await db('machines').insert({
      id: MACHINE2,
      hostname: 'b04-sesslist-machine-two',
      ip: '10.245.0.2',
      proxy_port: null,
      instance_count: 0,
      max_instances: 10,
      status: 'offline',
      last_seen: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });

    s1 = await insertSession(zhangId, MACHINE1, SessionStatus.CREATED);
    s2 = await insertSession(zhangId, null, SessionStatus.CONNECTED);
    s3 = await insertSession(wangId, MACHINE1, SessionStatus.DISCONNECTED, {
      updated_at: new Date(Date.now() + 3 * 86_400_000),
    });
    s4 = await insertSession(doomed!.id, MACHINE2, SessionStatus.ERROR, {
      updated_at: new Date(Date.now() + 2 * 86_400_000),
    });
    s5 = await insertSession(zhangId, MACHINE2, SessionStatus.COMPLETED, {
      updated_at: new Date(Date.now() + 86_400_000),
    });

    // 被删用户的会话还在：username 应该是 null
    await db('users').where({ id: doomed!.id }).del();
  });

  afterAll(async () => {
    await db('sessions').whereIn('user_id', createdUserIds).del();
    await db('machines').whereIn('id', [MACHINE1, MACHINE2]).del();
    await db('users').whereIn('id', createdUserIds).del();
    await app.close();
  });

  it('列表每一项都带 username / machine_name / machine_ip / machine_proxy_port', async () => {
    const data = await listSessions(`?userId=${zhangId}&limit=50`);
    expect(data.total).toBe(3);
    expect(data.items.length).toBe(3);

    for (const item of data.items) {
      expect(Object.keys(item)).toContain('username');
      expect(Object.keys(item)).toContain('machine_name');
      expect(Object.keys(item)).toContain('machine_ip');
      expect(Object.keys(item)).toContain('machine_proxy_port');
      expect(item.username).toBe(ZHANG_USERNAME);
    }

    const byId = new Map(data.items.map((item) => [item.id as string, item]));
    expect(byId.get(s1)!.machine_name).toBe('b04-sesslist-machine-one');
    expect(byId.get(s1)!.machine_ip).toBe('10.245.0.1');
    expect(byId.get(s1)!.machine_proxy_port).toBe(8080);

    // 没有机器的会话：后三个字段是 null，但键一定出现
    expect(byId.get(s2)!.machine_name).toBeNull();
    expect(byId.get(s2)!.machine_ip).toBeNull();
    expect(byId.get(s2)!.machine_proxy_port).toBeNull();
  });

  it('用户被删除的会话 username 是 null（机器字段照常）', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/sessions/${s4}`,
      headers: { cookie: `token=${adminToken}` },
    });
    expect(res.statusCode).toBe(200);
    const detail = res.json().data;
    expect(detail.username).toBeNull();
    expect(detail.machine_name).toBe('b04-sesslist-machine-two');
    expect(detail.machine_ip).toBe('10.245.0.2');
    expect(detail.machine_proxy_port).toBeNull(); // 机器2 没配代理端口
  });

  it('详情带这 4 个字段，值与列表一致', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/sessions/${s1}`,
      headers: { cookie: `token=${adminToken}` },
    });
    expect(res.statusCode).toBe(200);
    const detail = res.json().data;
    expect(detail.username).toBe(ZHANG_USERNAME);
    expect(detail.machine_name).toBe('b04-sesslist-machine-one');
    expect(detail.machine_ip).toBe('10.245.0.1');
    expect(detail.machine_proxy_port).toBe(8080);
    // 详情 schema 的其他字段不受影响
    expect(detail.last_activity).toBeNull();
    expect(detail.updated_at).toBeTruthy();
  });

  it('GET /api/admin/users/:id/sessions 的响应保持现状：不含 username 和 machine_* 字段', async () => {
    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/users/${zhangId}/sessions`,
      headers: { cookie: `token=${adminToken}` },
    });
    expect(res.statusCode).toBe(200);
    const items = res.json().data.items as Array<Record<string, unknown>>;
    expect(items.length).toBe(3);
    for (const item of items) {
      expect(item).not.toHaveProperty('username');
      expect(item).not.toHaveProperty('machine_name');
      expect(item).not.toHaveProperty('machine_ip');
      expect(item).not.toHaveProperty('machine_proxy_port');
    }
  });

  describe('search（会话 ID 前缀 / 用户名 / 邮箱）', () => {
    it('会话 ID 前缀命中', async () => {
      const data = await listSessions(`?search=${s1.slice(0, 8)}`);
      const ids = data.items.map((item) => item.id);
      expect(ids).toContain(s1);
      expect(ids).not.toContain(s3);
    });

    it('用户名包含命中', async () => {
      const data = await listSessions(`?search=${encodeURIComponent(ZHANG_USERNAME)}`);
      const ids = data.items.map((item) => item.id).sort();
      expect(ids).toEqual([s1, s2, s5].sort());
      expect(data.total).toBe(3);
    });

    it('邮箱包含命中', async () => {
      const data = await listSessions(`?search=${encodeURIComponent(ZHANG_EMAIL)}`);
      const ids = data.items.map((item) => item.id).sort();
      expect(ids).toEqual([s1, s2, s5].sort());
    });

    it('与状态筛选叠加时 total 一致', async () => {
      // 接口的 status 是粗粒度口径（active = created + connected）：张三的 created + connected 各一条
      const combined = await listSessions(`?search=${encodeURIComponent(ZHANG_USERNAME)}&status=active`);
      expect(combined.total).toBe(2);
      expect(combined.items.map((item) => item.id).sort()).toEqual([s1, s2].sort());
    });

    it('与日期筛选叠加时 total 一致', async () => {
      const today = new Date();
      const yyyy = today.getFullYear();
      const mm = String(today.getMonth() + 1).padStart(2, '0');
      const dd = String(today.getDate()).padStart(2, '0');
      const combined = await listSessions(
        `?search=${encodeURIComponent(ZHANG_USERNAME)}&startDate=${yyyy}-${mm}-${dd}`
      );
      expect(combined.total).toBe(3);
    });

    it('search 传空串按不传处理：结果与不带 search 完全一样', async () => {
      const without = await listSessions(`?userId=${zhangId}`);
      const withEmpty = await listSessions(`?userId=${zhangId}&search=`);
      expect(withEmpty).toEqual(without);
    });
  });

  describe('machineId（按机器筛选，含已结束 / 异常的历史会话）', () => {
    it('只返回这台机器的会话，覆盖全部状态', async () => {
      const data = await listSessions(`?machineId=${MACHINE1}`);
      const ids = data.items.map((item) => item.id).sort();
      expect(ids).toEqual([s1, s3].sort());
      expect(data.total).toBe(2);
    });

    it('machineId 不存在 → 空列表，不报错', async () => {
      const data = await listSessions(`?machineId=${randomUUID()}`);
      expect(data.total).toBe(0);
      expect(data.items).toEqual([]);
    });

    it('sort=updated_at 的排序正确（升序、降序）', async () => {
      const desc = await listSessions(`?machineId=${MACHINE2}&sort=updated_at&order=desc`);
      expect(desc.items.map((item) => item.id)).toEqual([s4, s5]);

      const asc = await listSessions(`?machineId=${MACHINE2}&sort=updated_at&order=asc`);
      expect(asc.items.map((item) => item.id)).toEqual([s5, s4]);
    });
  });

  it('machineId 与 search 可以叠加', async () => {
    const data = await listSessions(`?machineId=${MACHINE2}&search=${encodeURIComponent(ZHANG_USERNAME)}`);
    expect(data.items.map((item) => item.id)).toEqual([s5]);
  });
});
