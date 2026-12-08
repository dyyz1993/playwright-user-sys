import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import { randomUUID } from 'crypto';
import type { FastifyInstance } from 'fastify';
import { buildManager } from '../../../../manager/app.js';
import { generateToken, hashPassword } from '../../../../utils/auth.js';
import { db, initDatabase } from '../../../../config/database.js';
import { UserModel } from '../../../../models/user.model.js';
import { memoryStore } from '../../../../services/memory-store.service.js';
import { UserRole, SessionStatus } from '../../../../shared/types/index.js';

// graceful-shutdown 全局只能装一次进程信号处理器，与本测试无关
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

/**
 * B-02 现有管理接口增强与字段口径验收（buildManager + 真实 SQLite 库）：
 * - 验收 5：GET /api/admin/dashboard/stats 补 newUsers，loadInitialData() 只调用一次
 * - 验收 7：PUT /api/admin/users/:id 支持 email / webhook_url 空串清空、非法值 400、不传不变
 * - 验收 8：未设置时列表、详情、更新、创建、/api/auth/me、PUT /api/users/me 的 email / webhook_url 统一为 null
 * - 验收 9：DELETE /api/admin/users/:id 有进行中会话 → 409 user_has_active_sessions；不存在 404；管理员 403
 * - 验收 10：GET /api/admin/operation-logs/stats 支持 yesterday 与 startDate/endDate，总数与列表一致
 * - 验收 12：GET /api/admin/operation-logs?search= 命中管理员用户名、目标用户名、详情文本，与其它条件叠加，不带 search 行为不变
 * - 验收 13：GET /api/admin/users 列表项带 has_api_key 且仍不含 api_key
 */
describe('B-02 admin-api endpoints（仪表盘、用户字段口径、删除409、日志搜索统计、has_api_key）', () => {
  let app: FastifyInstance;
  let adminToken: string;
  let adminId: number;
  let adminUsername: string;

  const TS = Date.now();
  const PASSWORD = 'Password123';
  const createdUserIds: number[] = [];
  const createdSessionIds: string[] = [];
  const createdLogIds: number[] = [];

  beforeAll(async () => {
    app = await buildManager();
    await initDatabase();
    await app.ready();

    adminUsername = `b02_admin_main_${TS}`;
    const admin = await UserModel.create({
      username: adminUsername,
      password: await hashPassword(PASSWORD),
      role: UserRole.ADMIN,
      credits: 1000,
    });
    if (!admin) throw new Error('创建测试管理员失败');
    adminId = admin.id;
    createdUserIds.push(adminId);
    adminToken = generateToken({ id: adminId, username: admin.username, role: UserRole.ADMIN });
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (createdLogIds.length > 0) {
      await db('operation_logs').whereIn('id', createdLogIds).del();
    }
    if (createdSessionIds.length > 0) {
      await db('sessions').whereIn('id', createdSessionIds).del();
    }
    if (createdUserIds.length > 0) {
      await db('credit_history').whereIn('user_id', createdUserIds).del();
      await db('operation_logs').whereIn('target_user_id', createdUserIds).orWhereIn('admin_id', createdUserIds).del();
      await db('users').whereIn('id', createdUserIds).del();
    }
    await app.close();
  });

  // ========================================================
  // 验收 5：dashboard/stats 补 newUsers + loadInitialData 只调一次
  // ========================================================
  describe('GET /api/admin/dashboard/stats', () => {
    it('返回 newUsers（最近 7 天新增用户数）且其余字段不变，loadInitialData() 只调用一次', async () => {
      // 基线统计
      const baseRes = await app.inject({
        method: 'GET',
        url: '/api/admin/dashboard/stats',
        headers: { cookie: `token=${adminToken}` },
      });
      expect(baseRes.statusCode).toBe(200);
      const baseData = baseRes.json().data;
      expect(typeof baseData.newUsers).toBe('number');

      // 创建 1 个近期用户和 1 个 10 天前的老用户
      const recentUser = await UserModel.create({
        username: `b02_dash_recent_${TS}`,
        password: await hashPassword(PASSWORD),
        role: UserRole.USER,
      });
      const oldUser = await UserModel.create({
        username: `b02_dash_old_${TS}`,
        password: await hashPassword(PASSWORD),
        role: UserRole.USER,
      });
      if (!recentUser || !oldUser) throw new Error('创建仪表盘测试用户失败');
      createdUserIds.push(recentUser.id, oldUser.id);

      const tenDaysAgo = new Date(Date.now() - 10 * 24 * 60 * 60 * 1000);
      await db('users').where({ id: oldUser.id }).update({ created_at: tenDaysAgo });

      // 模拟内存里机器和会话都是 0（以前会触发两次 loadInitialData）
      vi.spyOn(memoryStore, 'getMachineStats').mockReturnValue({ total: 0, online: 0, offline: 0 });
      vi.spyOn(memoryStore, 'getSessionStats').mockReturnValue({ total: 0, active: 0 });
      const loadSpy = vi.spyOn(memoryStore, 'loadInitialData').mockResolvedValue(undefined);

      const res = await app.inject({
        method: 'GET',
        url: '/api/admin/dashboard/stats',
        headers: { cookie: `token=${adminToken}` },
      });

      expect(res.statusCode).toBe(200);
      expect(loadSpy).toHaveBeenCalledTimes(1);

      const data = res.json().data;
      expect(data.newUsers).toBe(baseData.newUsers + 1);
      expect(data.totalUsers).toBe(baseData.totalUsers + 2);
      for (const field of [
        'totalUsers',
        'activeUsers',
        'newUsers',
        'totalMachines',
        'onlineMachines',
        'totalSessions',
        'activeSessions',
        'totalCredits',
        'usedCredits',
      ]) {
        expect(typeof data[field]).toBe('number');
      }
    });
  });

  // ========================================================
  // 验收 7 & 8：PUT 清空语义与全接口 null 口径
  // ========================================================
  describe('用户接口清空语义与 null 口径', () => {
    it('没设置时创建、列表、详情、更新响应与 /api/auth/me、PUT /api/users/me 的 email / webhook_url 均为 null', async () => {
      const username = `b02_null_user_${TS}`;
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/admin/users',
        headers: { cookie: `token=${adminToken}` },
        payload: { username, password: PASSWORD, role: 'user', credits: 0 },
      });
      expect(createRes.statusCode).toBe(201);
      const created = createRes.json().data;
      createdUserIds.push(created.id);
      expect(created.email).toBeNull();

      // 列表
      const listRes = await app.inject({
        method: 'GET',
        url: `/api/admin/users?search=${encodeURIComponent(username)}`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(listRes.statusCode).toBe(200);
      const listItem = listRes.json().data.items.find((u: { id: number }) => u.id === created.id);
      expect(listItem).toBeDefined();
      expect(listItem.email).toBeNull();

      // 详情
      const detailRes = await app.inject({
        method: 'GET',
        url: `/api/admin/users/${created.id}`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(detailRes.statusCode).toBe(200);
      expect(detailRes.json().data.email).toBeNull();
      expect(detailRes.json().data.webhook_url).toBeNull();

      // 更新其它字段（不传 email / webhook_url）
      const updateRes = await app.inject({
        method: 'PUT',
        url: `/api/admin/users/${created.id}`,
        headers: { cookie: `token=${adminToken}` },
        payload: { status: 'active' },
      });
      expect(updateRes.statusCode).toBe(200);
      expect(updateRes.json().data.email).toBeNull();
      expect(updateRes.json().data.webhook_url).toBeNull();

      // GET /api/auth/me & PUT /api/users/me
      const userToken = generateToken({ id: created.id, username, role: UserRole.USER });
      const meRes = await app.inject({
        method: 'GET',
        url: '/api/auth/me',
        headers: { cookie: `token=${userToken}` },
      });
      expect(meRes.statusCode).toBe(200);
      expect(meRes.json().data.user.email).toBeNull();
      expect(meRes.json().data.user.webhook_url).toBeNull();

      const updateMeRes = await app.inject({
        method: 'PUT',
        url: '/api/users/me',
        headers: { cookie: `token=${userToken}` },
        payload: { email: '', webhook_url: '' },
      });
      expect(updateMeRes.statusCode).toBe(200);
      expect(updateMeRes.json().data.email).toBeNull();
      expect(updateMeRes.json().data.webhook_url).toBeNull();
    });

    it('PUT /api/admin/users/:id：email / webhook_url 传空串清空为 null；非法值 400；不传不变', async () => {
      const user = await UserModel.create({
        username: `b02_clear_user_${TS}`,
        password: await hashPassword(PASSWORD),
        email: 'before@example.com',
        webhook_url: 'https://example.com/hook',
        role: UserRole.USER,
      });
      if (!user) throw new Error('创建测试用户失败');
      createdUserIds.push(user.id);

      // 不传 email / webhook_url 时保持原值不变
      const noopRes = await app.inject({
        method: 'PUT',
        url: `/api/admin/users/${user.id}`,
        headers: { cookie: `token=${adminToken}` },
        payload: { status: 'active' },
      });
      expect(noopRes.statusCode).toBe(200);
      expect(noopRes.json().data.email).toBe('before@example.com');
      expect(noopRes.json().data.webhook_url).toBe('https://example.com/hook');

      // 非法值仍然 400
      const badEmail = await app.inject({
        method: 'PUT',
        url: `/api/admin/users/${user.id}`,
        headers: { cookie: `token=${adminToken}` },
        payload: { email: 'not-an-email' },
      });
      expect(badEmail.statusCode).toBe(400);

      const badWebhook = await app.inject({
        method: 'PUT',
        url: `/api/admin/users/${user.id}`,
        headers: { cookie: `token=${adminToken}` },
        payload: { webhook_url: 'not-a-url' },
      });
      expect(badWebhook.statusCode).toBe(400);

      const badProto = await app.inject({
        method: 'PUT',
        url: `/api/admin/users/${user.id}`,
        headers: { cookie: `token=${adminToken}` },
        payload: { webhook_url: 'file:///etc/passwd' },
      });
      expect(badProto.statusCode).toBe(400);

      // 传空串清空 email
      const clearEmail = await app.inject({
        method: 'PUT',
        url: `/api/admin/users/${user.id}`,
        headers: { cookie: `token=${adminToken}` },
        payload: { email: '' },
      });
      expect(clearEmail.statusCode).toBe(200);
      expect(clearEmail.json().data.email).toBeNull();
      expect(clearEmail.json().data.webhook_url).toBe('https://example.com/hook');

      // 传空串清空 webhook_url
      const clearHook = await app.inject({
        method: 'PUT',
        url: `/api/admin/users/${user.id}`,
        headers: { cookie: `token=${adminToken}` },
        payload: { webhook_url: '' },
      });
      expect(clearHook.statusCode).toBe(200);
      expect(clearHook.json().data.webhook_url).toBeNull();

      // 详情接口确认均为 null
      const detail = await app.inject({
        method: 'GET',
        url: `/api/admin/users/${user.id}`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(detail.statusCode).toBe(200);
      expect(detail.json().data.email).toBeNull();
      expect(detail.json().data.webhook_url).toBeNull();
    });
  });

  // ========================================================
  // 验收 9：DELETE /api/admin/users/:id → 409 / 404 / 403
  // ========================================================
  describe('DELETE /api/admin/users/:id', () => {
    it('有进行中会话返回 409 user_has_active_sessions；不存在返回 404；删除管理员返回 403', async () => {
      const activeUser = await UserModel.create({
        username: `b02_del_active_${TS}`,
        password: await hashPassword(PASSWORD),
        role: UserRole.USER,
      });
      if (!activeUser) throw new Error('创建测试用户失败');
      createdUserIds.push(activeUser.id);

      const sessId = randomUUID();
      await db('sessions').insert({
        id: sessId,
        user_id: activeUser.id,
        machine_id: null,
        port: null,
        status: SessionStatus.CONNECTED,
        options: null,
        start_time: new Date(),
        created_at: new Date(),
        updated_at: new Date(),
      });
      createdSessionIds.push(sessId);

      // 有进行中会话 → 409 + 固定错误码 user_has_active_sessions
      const conflictRes = await app.inject({
        method: 'DELETE',
        url: `/api/admin/users/${activeUser.id}`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(conflictRes.statusCode).toBe(409);
      expect(conflictRes.json()).toEqual({
        success: false,
        error: 'user_has_active_sessions',
      });

      // 不存在 → 404
      const notFoundRes = await app.inject({
        method: 'DELETE',
        url: '/api/admin/users/99999999',
        headers: { cookie: `token=${adminToken}` },
      });
      expect(notFoundRes.statusCode).toBe(404);

      // 不能删管理员 → 403
      const forbiddenRes = await app.inject({
        method: 'DELETE',
        url: `/api/admin/users/${adminId}`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(forbiddenRes.statusCode).toBe(403);
    });
  });

  // ========================================================
  // 验收 13：GET /api/admin/users 带 has_api_key 且仍不含 api_key
  // ========================================================
  describe('GET /api/admin/users has_api_key', () => {
    it('有 Key 的用户 has_api_key=true，无 Key 的 has_api_key=false，且响应不含 api_key', async () => {
      const prefix = `b02_haskey_${TS}`;
      const withKey = await UserModel.create({
        username: `${prefix}_yes`,
        password: await hashPassword(PASSWORD),
        role: UserRole.USER,
      });
      const withoutKey = await UserModel.create({
        username: `${prefix}_no`,
        password: await hashPassword(PASSWORD),
        role: UserRole.USER,
      });
      if (!withKey || !withoutKey) throw new Error('创建测试用户失败');
      createdUserIds.push(withKey.id, withoutKey.id);
      await db('users').where({ id: withoutKey.id }).update({ api_key: null });

      const res = await app.inject({
        method: 'GET',
        url: `/api/admin/users?search=${encodeURIComponent(prefix)}&limit=10`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(res.statusCode).toBe(200);
      const items = res.json().data.items as Array<Record<string, unknown>>;
      const yesItem = items.find((u) => u.id === withKey.id);
      const noItem = items.find((u) => u.id === withoutKey.id);

      expect(yesItem).toBeDefined();
      expect(yesItem?.has_api_key).toBe(true);
      expect(yesItem).not.toHaveProperty('api_key');

      expect(noItem).toBeDefined();
      expect(noItem?.has_api_key).toBe(false);
      expect(noItem).not.toHaveProperty('api_key');
    });
  });

  // ========================================================
  // 端到端串联：充值接口写入的流水可通过 GET /api/admin/credits/history?action=recharge 查到
  // ========================================================
  describe('充值接口与积分明细接口串联', () => {
    it('单条充值、批量充值、建用户初始积分均可在 GET /api/admin/credits/history?action=recharge 查到', async () => {
      const createRes = await app.inject({
        method: 'POST',
        url: '/api/admin/users',
        headers: { cookie: `token=${adminToken}` },
        payload: {
          username: `b02_e2e_rc_${TS}`,
          password: PASSWORD,
          credits: 20,
        },
      });
      expect(createRes.statusCode).toBe(201);
      const uid = createRes.json().data.id as number;
      createdUserIds.push(uid);

      const singleRes = await app.inject({
        method: 'POST',
        url: `/api/admin/users/${uid}/credits`,
        headers: { cookie: `token=${adminToken}` },
        payload: { amount: 30, reason: 'HTTP单条充值' },
      });
      expect(singleRes.statusCode).toBe(200);

      const batchRes = await app.inject({
        method: 'POST',
        url: '/api/admin/users/batch-recharge',
        headers: { cookie: `token=${adminToken}` },
        payload: { userIds: [uid], credits: 50, reason: 'HTTP批量充值' },
      });
      expect(batchRes.statusCode).toBe(200);
      expect(batchRes.json().data.recharged).toEqual([uid]);

      const histRes = await app.inject({
        method: 'GET',
        url: `/api/admin/credits/history?userId=${uid}&action=recharge&order=asc`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(histRes.statusCode).toBe(200);
      const histData = histRes.json().data;
      expect(histData.total).toBe(3);
      expect(
        histData.items.map((i: { amount: number; balance_after: number; description: string }) => [
          i.amount,
          i.balance_after,
          i.description,
        ])
      ).toEqual([
        [20, 20, '创建用户时的初始积分'],
        [30, 50, 'HTTP单条充值'],
        [50, 100, 'HTTP批量充值'],
      ]);
    });
  });

  // ========================================================
  // 验收 10 & 12：操作日志 stats（yesterday + 日期区间）与列表 search
  // ========================================================
  describe('操作日志 stats 与列表 search', () => {
    let targetUserId: number;
    let targetUsername: string;
    let secondAdminId: number;
    let secondAdminUsername: string;

    beforeAll(async () => {
      targetUsername = `b02_log_target_${TS}`;
      secondAdminUsername = `b02_log_opadm_${TS}`;

      const targetUser = await UserModel.create({
        username: targetUsername,
        password: await hashPassword(PASSWORD),
        role: UserRole.USER,
      });
      const secondAdmin = await UserModel.create({
        username: secondAdminUsername,
        password: await hashPassword(PASSWORD),
        role: UserRole.ADMIN,
      });
      if (!targetUser || !secondAdmin) throw new Error('创建日志测试用户失败');
      targetUserId = targetUser.id;
      secondAdminId = secondAdmin.id;
      createdUserIds.push(targetUserId, secondAdminId);

      const now = new Date();
      const todayNoon = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0);
      const yesterdayNoon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12, 0, 0);
      const fixedDate = new Date('2025-06-11T09:00:00.000Z');

      const insertLog = async (row: {
        admin_id: number;
        action: string;
        target_user_id: number | null;
        details: Record<string, unknown> | null;
        created_at: Date;
      }) => {
        const [id] = await db('operation_logs').insert({
          admin_id: row.admin_id,
          action: row.action,
          target_user_id: row.target_user_id,
          details: row.details ? JSON.stringify(row.details) : null,
          created_at: row.created_at,
          updated_at: row.created_at,
        });
        createdLogIds.push(id);
      };

      // 今天的日志：由 secondAdmin 操作，target_user_id = null，details 含特殊关键字
      await insertLog({
        admin_id: secondAdminId,
        action: 'b02_custom_action',
        target_user_id: null,
        details: { reason: `VIPRewardToken_${TS}` },
        created_at: todayNoon,
      });

      // 昨天的日志：由主管理员操作 targetUser
      await insertLog({
        admin_id: adminId,
        action: 'b02_yesterday_action',
        target_user_id: targetUserId,
        details: { note: 'yesterday_entry' },
        created_at: yesterdayNoon,
      });

      // 固定日期区间 2025-06-10 ~ 2025-06-12 的日志
      await insertLog({
        admin_id: adminId,
        action: 'b02_range_action',
        target_user_id: targetUserId,
        details: { ticket: `RANGE_${TS}` },
        created_at: fixedDate,
      });
    });

    it('GET /api/admin/operation-logs/stats：dateRange=yesterday 总数与列表一致；startDate/endDate 生效', async () => {
      const statsY = await app.inject({
        method: 'GET',
        url: '/api/admin/operation-logs/stats?dateRange=yesterday',
        headers: { cookie: `token=${adminToken}` },
      });
      const listY = await app.inject({
        method: 'GET',
        url: '/api/admin/operation-logs?dateRange=yesterday',
        headers: { cookie: `token=${adminToken}` },
      });
      expect(statsY.statusCode).toBe(200);
      expect(listY.statusCode).toBe(200);
      expect(statsY.json().data.total).toBeGreaterThanOrEqual(1);
      expect(statsY.json().data.total).toBe(listY.json().data.total);
      expect(statsY.json().data.byAction.b02_yesterday_action).toBeGreaterThanOrEqual(1);

      // 自定义日期区间
      const statsRange = await app.inject({
        method: 'GET',
        url: '/api/admin/operation-logs/stats?startDate=2025-06-10&endDate=2025-06-12',
        headers: { cookie: `token=${adminToken}` },
      });
      const listRange = await app.inject({
        method: 'GET',
        url: '/api/admin/operation-logs?startDate=2025-06-10&endDate=2025-06-12',
        headers: { cookie: `token=${adminToken}` },
      });
      expect(statsRange.statusCode).toBe(200);
      expect(listRange.statusCode).toBe(200);
      expect(statsRange.json().data.total).toBe(1);
      expect(statsRange.json().data.total).toBe(listRange.json().data.total);
      expect(statsRange.json().data.byAction).toEqual({ b02_range_action: 1 });
    });

    it('GET /api/admin/operation-logs?search= 命中管理员用户名、目标用户名、详情文本，支持叠加、超长 400、空串不筛选', async () => {
      // 1. 命中管理员用户名（大小写不敏感）
      const byAdmin = await app.inject({
        method: 'GET',
        url: `/api/admin/operation-logs?search=${encodeURIComponent(secondAdminUsername.toUpperCase())}`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(byAdmin.statusCode).toBe(200);
      expect(byAdmin.json().data.total).toBe(1);
      expect(byAdmin.json().data.items[0].username).toBe(secondAdminUsername);
      expect(byAdmin.json().data.items[0].target_user_id).toBeNull();

      // 2. 命中目标用户名
      const byTarget = await app.inject({
        method: 'GET',
        url: `/api/admin/operation-logs?search=${encodeURIComponent(targetUsername)}`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(byTarget.statusCode).toBe(200);
      expect(byTarget.json().data.total).toBe(2);
      expect(
        byTarget
          .json()
          .data.items.every((item: { target_user_id: number | null }) => item.target_user_id === targetUserId)
      ).toBe(true);

      // 3. 命中详情文本（大小写不敏感）
      const byDetails = await app.inject({
        method: 'GET',
        url: `/api/admin/operation-logs?search=${encodeURIComponent(`viprewardtoken_${TS}`)}`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(byDetails.statusCode).toBe(200);
      expect(byDetails.json().data.total).toBe(1);
      expect(byDetails.json().data.items[0].action).toBe('b02_custom_action');

      // 4. 与 action + dateRange 叠加，total 一致
      const combined = await app.inject({
        method: 'GET',
        url: `/api/admin/operation-logs?search=${encodeURIComponent(targetUsername)}&action=b02_yesterday_action&dateRange=yesterday`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(combined.statusCode).toBe(200);
      expect(combined.json().data.total).toBe(1);
      expect(combined.json().data.items).toHaveLength(1);
      expect(combined.json().data.items[0].action).toBe('b02_yesterday_action');

      // 5. search 超过 64 字符 → 400
      const tooLong = await app.inject({
        method: 'GET',
        url: `/api/admin/operation-logs?search=${'x'.repeat(65)}`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(tooLong.statusCode).toBe(400);

      // 6. 不带 search 与全空格 search 结果完全一致（包含 target_user_id=null 的行）
      const noSearch = await app.inject({
        method: 'GET',
        url: '/api/admin/operation-logs?action=b02_custom_action',
        headers: { cookie: `token=${adminToken}` },
      });
      const blankSearch = await app.inject({
        method: 'GET',
        url: '/api/admin/operation-logs?action=b02_custom_action&search=%20%20%20',
        headers: { cookie: `token=${adminToken}` },
      });
      expect(noSearch.statusCode).toBe(200);
      expect(blankSearch.statusCode).toBe(200);
      expect(blankSearch.json().data).toEqual(noSearch.json().data);
      expect(noSearch.json().data.total).toBe(1);
      expect(noSearch.json().data.items[0].target_user_id).toBeNull();
    });
  });
});
