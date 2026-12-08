import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'crypto';
import type { FastifyInstance } from 'fastify';
import { buildManager } from '../../../../manager/app.js';
import { generateToken } from '../../../../utils/auth.js';
import { db, initDatabase } from '../../../../config/database.js';
import { UserModel } from '../../../../models/user.model.js';
import { UserRole, SessionStatus } from '../../../../shared/types/index.js';
import { hashPassword } from '../../../../utils/auth.js';

// graceful-shutdown 全局只能装一次进程信号处理器，它和这里要测的机器列表无关
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

/**
 * GET /api/admin/machines（新后台机器列表）。
 * 用 buildManager + 真实 SQLite 库：列表与详情的取数口径、status 筛选 / 推导、search 都按真实数据断言。
 */
describe('console-api GET /api/admin/machines', () => {
  let app: FastifyInstance;
  let adminToken: string;
  let userToken: string;
  let userId: number;

  const PASSWORD = 'password123';
  const ADMIN_USERNAME = `b04_machines_admin_${Date.now()}`;
  const USER_USERNAME = `b04_machines_user_${Date.now()}`;

  /** 本文件插过的机器 id，afterAll 按 id 清理 */
  const createdMachineIds = new Set<string>();

  /** 直接插机器行：完全控制状态 / 实例数 / 指标 */
  async function insertMachine(
    overrides: Partial<{
      id: string;
      hostname: string;
      ip: string;
      grpcPort: number | null;
      proxyPort: number | null;
      cpuUsage: number;
      memoryUsage: number;
      diskUsage: number;
      instanceCount: number;
      maxInstances: number;
      status: string;
    }> = {}
  ): Promise<string> {
    const id = overrides.id ?? `b04m-${randomUUID()}`;
    createdMachineIds.add(id);
    await db('machines').insert({
      id,
      hostname: overrides.hostname ?? `b04-host-${id.slice(-8)}`,
      ip: overrides.ip ?? `10.242.${Math.floor(Math.random() * 200) + 1}.${Math.floor(Math.random() * 200) + 1}`,
      grpc_port: overrides.grpcPort ?? 50051,
      proxy_port: overrides.proxyPort ?? null,
      cpu_usage: overrides.cpuUsage ?? 10,
      memory_usage: overrides.memoryUsage ?? 20,
      disk_usage: overrides.diskUsage ?? 30,
      instance_count: overrides.instanceCount ?? 0,
      max_instances: overrides.maxInstances ?? 10,
      status: overrides.status ?? 'online',
      last_seen: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    return id;
  }

  async function insertSession(machineId: string | null, status: SessionStatus) {
    const id = randomUUID();
    await db('sessions').insert({
      id,
      user_id: userId,
      machine_id: machineId,
      port: null,
      status,
      options: null,
      start_time: new Date(),
      created_at: new Date(),
      updated_at: new Date(),
    });
    return id;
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
  });

  afterAll(async () => {
    // 只清理本文件造的数据（按记录下来的 id）
    await db('sessions').where('user_id', userId).del();
    for (const machineId of createdMachineIds) {
      await db('machines').where({ id: machineId }).del();
    }
    await db('users').where('username', ADMIN_USERNAME).del();
    await db('users').where('username', USER_USERNAME).del();
    await app.close();
  });

  it('列表每一项与逐个请求详情得到的字段完全一致（activeSessions 数 created + connected）', async () => {
    const fullId = await insertMachine({ hostname: 'b04-host-full', ip: '10.242.11.11', instanceCount: 2 });
    const idleId = await insertMachine({ hostname: 'b04-host-idle', ip: '10.242.11.12' });
    const offlineId = await insertMachine({
      hostname: 'b04-host-down',
      ip: '10.242.11.13',
      status: 'offline',
    });

    await insertSession(fullId, SessionStatus.CREATED);
    await insertSession(fullId, SessionStatus.CONNECTED);
    await insertSession(fullId, SessionStatus.DISCONNECTED); // 已断开不算进行中
    await insertSession(idleId, SessionStatus.CREATED);

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/admin/machines',
      headers: { cookie: `token=${adminToken}` },
    });
    if (listRes.statusCode !== 200) console.log('LIST PAYLOAD:', listRes.payload);
    expect(listRes.statusCode).toBe(200);
    const listBody = listRes.json();
    expect(listBody.success).toBe(true);

    const detailIds = [fullId, idleId, offlineId];
    for (const machineId of detailIds) {
      const listItem = listBody.data.items.find((item: { id: string }) => item.id === machineId);
      expect(listItem, `列表里应该有机器 ${machineId}`).toBeTruthy();

      const detailRes = await app.inject({
        method: 'GET',
        url: `/api/admin/machines/${machineId}`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(detailRes.statusCode).toBe(200);
      const detail = detailRes.json().data;

      // 同一个数据源：逐字段对比（列表项不允许比详情少字段）
      expect(listItem.hostname).toBe(detail.hostname);
      expect(listItem.ip).toBe(detail.ip);
      // 端口字段：列表 schema 声明为可空（未配置补 null），详情 schema 是可选（未配置时键不出现）——语义一致
      expect(listItem.grpcPort ?? null).toBe(detail.grpcPort ?? null);
      expect(listItem.proxyPort ?? null).toBe(detail.proxyPort ?? null);
      expect(listItem.cpuUsage).toBe(detail.cpuUsage);
      expect(listItem.memoryUsage).toBe(detail.memoryUsage);
      expect(listItem.diskUsage).toBe(detail.diskUsage);
      expect(listItem.instanceCount).toBe(detail.instanceCount);
      expect(listItem.maxInstances).toBe(detail.maxInstances);
      expect(listItem.lastSeen).toBe(detail.lastSeen);
      expect(listItem.status).toBe(detail.status);
      expect(listItem.healthStatus).toBe(detail.healthStatus);
      expect(listItem.activeSessions).toBe(detail.activeSessions);
    }

    const fullInList = listBody.data.items.find((item: { id: string }) => item.id === fullId);
    expect(fullInList.activeSessions).toBe(2); // created + connected，disconnected 不算
  });

  it('在线且实例数达到上限的机器 status 是 busy；离线是 offline；在线未满是 online', async () => {
    const busyId = await insertMachine({
      hostname: 'b04-host-busy-full',
      ip: '10.242.12.21',
      instanceCount: 10,
      maxInstances: 10,
    });
    const offlineId = await insertMachine({
      hostname: 'b04-host-busy-offline',
      ip: '10.242.12.22',
      status: 'offline',
      instanceCount: 10,
      maxInstances: 10,
    });
    const onlineId = await insertMachine({
      hostname: 'b04-host-busy-online',
      ip: '10.242.12.23',
      instanceCount: 3,
      maxInstances: 10,
    });

    const res = await app.inject({
      method: 'GET',
      url: '/api/admin/machines',
      headers: { cookie: `token=${adminToken}` },
    });
    const items = res.json().data.items as Array<{ id: string; status: string }>;
    const byId = new Map(items.map((item) => [item.id, item.status]));
    expect(byId.get(busyId)).toBe('busy');
    expect(byId.get(offlineId)).toBe('offline');
    expect(byId.get(onlineId)).toBe('online');
  });

  it('status 筛选生效；库里历史遗留的 busy 按「在线」处理、未满时推导为 online', async () => {
    const busyId = await insertMachine({
      hostname: 'b04-host-db-busy',
      ip: '10.242.13.31',
      status: 'busy', // 只可能由旧的 /api/machines/:id/status 写进来
      instanceCount: 1,
      maxInstances: 10,
    });

    const busyRes = await app.inject({
      method: 'GET',
      url: '/api/admin/machines?status=busy',
      headers: { cookie: `token=${adminToken}` },
    });
    expect(busyRes.json().data.items.every((item: { status: string }) => item.status === 'busy')).toBe(true);

    const onlineRes = await app.inject({
      method: 'GET',
      url: '/api/admin/machines?status=online',
      headers: { cookie: `token=${adminToken}` },
    });
    const onlineItems = onlineRes.json().data.items as Array<{ id: string; status: string }>;
    expect(onlineItems.some((item) => item.id === busyId)).toBe(true);
    expect(onlineItems.every((item) => item.status === 'online')).toBe(true);
  });

  it('search 匹配主机名和 IP、不区分大小写；不传时返回全部；按 hostname 升序', async () => {
    const marker = `${Date.now()}Xy`;
    const alphaId = await insertMachine({ hostname: `b04-host-${marker}-alpha`, ip: '10.242.14.41' });
    const betaId = await insertMachine({ hostname: `b04-host-${marker}-beta`, ip: '10.242.14.99' });

    const byHost = await app.inject({
      method: 'GET',
      url: `/api/admin/machines?search=${('b04-host-' + marker).toLowerCase()}`,
      headers: { cookie: `token=${adminToken}` },
    });
    const hostItems = byHost.json().data.items as Array<{ id: string }>;
    expect(hostItems.map((item) => item.id).sort()).toEqual([alphaId, betaId].sort());

    const byIp = await app.inject({
      method: 'GET',
      url: `/api/admin/machines?search=10.242.14.99`,
      headers: { cookie: `token=${adminToken}` },
    });
    const ipItems = byIp.json().data.items as Array<{ id: string }>;
    expect(ipItems.map((item) => item.id)).toEqual([betaId]);

    const ordered = await app.inject({
      method: 'GET',
      url: '/api/admin/machines?search=b04-host-',
      headers: { cookie: `token=${adminToken}` },
    });
    const orderedHostnames = (ordered.json().data.items as Array<{ hostname: string }>).map((item) => item.hostname);
    const sorted = [...orderedHostnames].sort((a, b) => a.localeCompare(b));
    expect(orderedHostnames).toEqual(sorted);

    const all = await app.inject({
      method: 'GET',
      url: '/api/admin/machines',
      headers: { cookie: `token=${adminToken}` },
    });
    expect(all.json().data.total).toBeGreaterThan(0);
    expect(all.json().data.items.length).toBe(all.json().data.total);
  });

  it('非管理员访问 403，未登录 401', async () => {
    const forbidden = await app.inject({
      method: 'GET',
      url: '/api/admin/machines',
      headers: { cookie: `token=${userToken}` },
    });
    expect(forbidden.statusCode).toBe(403);

    const unauthorized = await app.inject({ method: 'GET', url: '/api/admin/machines' });
    expect(unauthorized.statusCode).toBe(401);
  });

  it('入参不合法：status 非法值、search 超长 → 400', async () => {
    const badStatus = await app.inject({
      method: 'GET',
      url: '/api/admin/machines?status=running',
      headers: { cookie: `token=${adminToken}` },
    });
    expect(badStatus.statusCode).toBe(400);

    const longSearch = await app.inject({
      method: 'GET',
      url: `/api/admin/machines?search=${'k'.repeat(101)}`,
      headers: { cookie: `token=${adminToken}` },
    });
    expect(longSearch.statusCode).toBe(400);
  });

  it('healthStatus 口径：实例使用率 ≥ 90% 的在线机器是 warning（列表与详情一致）', async () => {
    const warningId = await insertMachine({
      hostname: 'b04-host-warning',
      ip: '10.242.15.51',
      instanceCount: 9,
      maxInstances: 10,
    });

    const listRes = await app.inject({
      method: 'GET',
      url: '/api/admin/machines',
      headers: { cookie: `token=${adminToken}` },
    });
    const item = (listRes.json().data.items as Array<{ id: string; healthStatus: string }>).find(
      (candidate) => candidate.id === warningId
    );
    expect(item!.healthStatus).toBe('warning');

    const detailRes = await app.inject({
      method: 'GET',
      url: `/api/admin/machines/${warningId}`,
      headers: { cookie: `token=${adminToken}` },
    });
    expect(detailRes.json().data.healthStatus).toBe('warning');
  });
});
