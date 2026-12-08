import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'crypto';
import type { FastifyInstance } from 'fastify';
import { buildManager } from '../../../../manager/app.js';
import { generateToken, hashPassword } from '../../../../utils/auth.js';
import { db, initDatabase } from '../../../../config/database.js';
import { UserModel } from '../../../../models/user.model.js';
import { UserRole, SessionStatus } from '../../../../shared/types/index.js';

// graceful-shutdown 全局只能装一次进程信号处理器，与本测试无关
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

/**
 * B-02 四个新增接口（buildManager + 真实 SQLite 库）：
 * - GET /api/admin/credits/history
 * - GET /api/users/me/credits
 * - GET /api/users/me/stats
 * - GET /api/users/me/api-key
 */
describe('console-api credits & /api/users/me/* routes', () => {
  let app: FastifyInstance;
  let adminToken: string;
  let userAToken: string;
  let userBToken: string;
  let noKeyToken: string;

  let adminId: number;
  let userAId: number;
  let userBId: number;
  let deletedUserId: number;
  let noKeyUserId: number;
  let userAApiKey: string;

  const TS = Date.now();
  const PASSWORD = 'Password123';
  const ADMIN_USERNAME = `b02_credits_admin_${TS}`;
  const USER_A_USERNAME = `b02_credits_usera_${TS}`;
  const USER_B_USERNAME = `b02_credits_userb_${TS}`;
  const DELETED_USERNAME = `b02_credits_del_${TS}`;
  const NO_KEY_USERNAME = `b02_credits_nokey_${TS}`;

  const createdCreditIds: number[] = [];
  const createdSessionIds: string[] = [];

  async function insertCreditRow(row: {
    user_id: number;
    action: string;
    amount: number;
    balance_after: number;
    description: string | null;
    created_at: Date;
  }): Promise<number> {
    const [id] = await db('credit_history').insert({
      user_id: row.user_id,
      action: row.action,
      amount: row.amount,
      balance_after: row.balance_after,
      description: row.description,
      metadata: JSON.stringify({ test: true }),
      created_at: row.created_at,
      updated_at: row.created_at,
    });
    createdCreditIds.push(id);
    return id;
  }

  async function insertSessionRow(row: { user_id: number; duration: number; credits_used: number }): Promise<string> {
    const id = randomUUID();
    const now = new Date();
    await db('sessions').insert({
      id,
      user_id: row.user_id,
      machine_id: null,
      port: null,
      status: SessionStatus.COMPLETED,
      options: null,
      start_time: now,
      end_time: now,
      duration: row.duration,
      credits_used: row.credits_used,
      created_at: now,
      updated_at: now,
    });
    createdSessionIds.push(id);
    return id;
  }

  beforeAll(async () => {
    app = await buildManager();
    await initDatabase();
    await app.ready();

    const hashedPassword = await hashPassword(PASSWORD);

    const admin = await UserModel.create({
      username: ADMIN_USERNAME,
      password: hashedPassword,
      role: UserRole.ADMIN,
      credits: 1000,
    });
    if (!admin) throw new Error('创建管理员失败');
    adminId = admin.id;
    adminToken = generateToken({ id: adminId, username: admin.username, role: UserRole.ADMIN });

    const userA = await UserModel.create({
      username: USER_A_USERNAME,
      password: hashedPassword,
      role: UserRole.USER,
      credits: 200,
    });
    if (!userA || !userA.api_key) throw new Error('创建用户 A 失败');
    userAId = userA.id;
    userAApiKey = userA.api_key;
    userAToken = generateToken({ id: userAId, username: userA.username, role: UserRole.USER });

    const userB = await UserModel.create({
      username: USER_B_USERNAME,
      password: hashedPassword,
      role: UserRole.USER,
      credits: 50,
    });
    if (!userB) throw new Error('创建用户 B 失败');
    userBId = userB.id;
    userBToken = generateToken({ id: userBId, username: userB.username, role: UserRole.USER });

    const deletedUser = await UserModel.create({
      username: DELETED_USERNAME,
      password: hashedPassword,
      role: UserRole.USER,
      credits: 10,
    });
    if (!deletedUser) throw new Error('创建待删除用户失败');
    deletedUserId = deletedUser.id;

    const noKeyUser = await UserModel.create({
      username: NO_KEY_USERNAME,
      password: hashedPassword,
      role: UserRole.USER,
      credits: 0,
    });
    if (!noKeyUser) throw new Error('创建无 Key 用户失败');
    noKeyUserId = noKeyUser.id;
    await db('users').where({ id: noKeyUserId }).update({ api_key: null });
    noKeyToken = generateToken({ id: noKeyUserId, username: noKeyUser.username, role: UserRole.USER });

    // 为用户 A、用户 B、被删用户造多条不同时间与动作的积分流水
    const now = new Date();
    const todayNoon = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 12, 0, 0);
    const yesterdayNoon = new Date(now.getFullYear(), now.getMonth(), now.getDate() - 1, 12, 0, 0);
    const oldFixedDate = new Date('2025-05-11T08:00:00.000Z');
    const olderFixedDate = new Date('2025-05-09T08:00:00.000Z');

    // 用户 A 共 6 条（用于验证 /api/users/me/credits 缺省 limit=5 与筛选）
    await insertCreditRow({
      user_id: userAId,
      action: 'recharge',
      amount: 100,
      balance_after: 100,
      description: '今天充值',
      created_at: new Date(todayNoon.getTime() + 3000),
    });
    await insertCreditRow({
      user_id: userAId,
      action: 'add', // 库里的旧值，应被 action=recharge 命中并映射成 recharge
      amount: 50,
      balance_after: 150,
      description: '历史旧值充值',
      created_at: new Date(todayNoon.getTime() + 2000),
    });
    await insertCreditRow({
      user_id: userAId,
      action: 'use',
      amount: 10,
      balance_after: 140,
      description: '会话扣减',
      created_at: new Date(todayNoon.getTime() + 1000),
    });
    await insertCreditRow({
      user_id: userAId,
      action: 'refund',
      amount: 5,
      balance_after: 145,
      description: '昨天退还',
      created_at: yesterdayNoon,
    });
    await insertCreditRow({
      user_id: userAId,
      action: 'use',
      amount: 3,
      balance_after: 142,
      description: '固定日期范围内',
      created_at: oldFixedDate,
    });
    await insertCreditRow({
      user_id: userAId,
      action: 'use',
      amount: 2,
      balance_after: 140,
      description: '固定日期范围外',
      created_at: olderFixedDate,
    });

    // 用户 B 的一条流水
    await insertCreditRow({
      user_id: userBId,
      action: 'recharge',
      amount: 50,
      balance_after: 50,
      description: '用户B充值',
      created_at: new Date(todayNoon.getTime() + 4000),
    });

    // 被删除用户的流水（随后删除该用户，验证 username 为 null）
    await insertCreditRow({
      user_id: deletedUserId,
      action: 'use',
      amount: 1,
      balance_after: 9,
      description: null,
      created_at: new Date(todayNoon.getTime() + 5000),
    });
    await db('users').where({ id: deletedUserId }).del();

    // 为用户 A 与用户 B 各造会话，用于验证 /api/users/me/stats 只统计当前用户
    await insertSessionRow({ user_id: userAId, duration: 120, credits_used: 2 });
    await insertSessionRow({ user_id: userAId, duration: 180, credits_used: 3 });
    await insertSessionRow({ user_id: userBId, duration: 600, credits_used: 10 });
  });

  afterAll(async () => {
    if (createdCreditIds.length > 0) {
      await db('credit_history').whereIn('id', createdCreditIds).del();
    }
    if (createdSessionIds.length > 0) {
      await db('sessions').whereIn('id', createdSessionIds).del();
    }
    await db('users').whereIn('id', [adminId, userAId, userBId, deletedUserId, noKeyUserId]).del();
    await app.close();
  });

  // ========================================================
  // 1. GET /api/admin/credits/history
  // ========================================================
  describe('GET /api/admin/credits/history', () => {
    it('未登录返回 401，普通用户返回 403', async () => {
      const noAuth = await app.inject({ method: 'GET', url: '/api/admin/credits/history' });
      expect(noAuth.statusCode).toBe(401);

      const forbidden = await app.inject({
        method: 'GET',
        url: '/api/admin/credits/history',
        headers: { cookie: `token=${userAToken}` },
      });
      expect(forbidden.statusCode).toBe(403);
    });

    it('非法入参返回 400', async () => {
      const badUrls = [
        '/api/admin/credits/history?page=0',
        '/api/admin/credits/history?page=abc',
        '/api/admin/credits/history?limit=0',
        '/api/admin/credits/history?limit=101',
        '/api/admin/credits/history?userId=0',
        '/api/admin/credits/history?userId=-5',
        `/api/admin/credits/history?action=${'a'.repeat(33)}`,
        '/api/admin/credits/history?dateRange=year',
        '/api/admin/credits/history?startDate=not-a-date',
        '/api/admin/credits/history?endDate=2026-02-30',
        '/api/admin/credits/history?sort=amount',
        '/api/admin/credits/history?order=up',
      ];

      for (const url of badUrls) {
        const res = await app.inject({
          method: 'GET',
          url,
          headers: { cookie: `token=${adminToken}` },
        });
        expect(res.statusCode, `期望 ${url} 返回 400，实际 ${res.statusCode}: ${res.payload}`).toBe(400);
        expect(res.json().success).toBe(false);
      }
    });

    it('默认按时间倒序、支持正序，携带 username（用户被删时为 null），旧值 add 映射为 recharge', async () => {
      const descRes = await app.inject({
        method: 'GET',
        url: `/api/admin/credits/history?userId=${userAId}&limit=20`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(descRes.statusCode).toBe(200);
      const descBody = descRes.json();
      expect(descBody.success).toBe(true);
      expect(descBody.data.total).toBe(6);
      expect(descBody.data.items).toHaveLength(6);

      const timesDesc = descBody.data.items.map((item: { created_at: string }) => new Date(item.created_at).getTime());
      for (let i = 1; i < timesDesc.length; i++) {
        expect(timesDesc[i - 1]).toBeGreaterThanOrEqual(timesDesc[i]);
      }

      // 每一项都带 username 且旧值 add 被映射为 recharge
      for (const item of descBody.data.items) {
        expect(item.username).toBe(USER_A_USERNAME);
        expect(item.action).not.toBe('add');
        expect(typeof item.created_at).toBe('string');
      }

      // 正序
      const ascRes = await app.inject({
        method: 'GET',
        url: `/api/admin/credits/history?userId=${userAId}&sort=created_at&order=asc&limit=20`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(ascRes.statusCode).toBe(200);
      const ascItems = ascRes.json().data.items;
      const timesAsc = ascItems.map((item: { created_at: string }) => new Date(item.created_at).getTime());
      for (let i = 1; i < timesAsc.length; i++) {
        expect(timesAsc[i - 1]).toBeLessThanOrEqual(timesAsc[i]);
      }

      // 被删用户的流水 username 应为 null，description 可为 null
      const delRes = await app.inject({
        method: 'GET',
        url: `/api/admin/credits/history?userId=${deletedUserId}`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(delRes.statusCode).toBe(200);
      const delData = delRes.json().data;
      expect(delData.total).toBe(1);
      expect(delData.items[0].username).toBeNull();
      expect(delData.items[0].description).toBeNull();
    });

    it('action=recharge 同时匹配库里旧值 add，其他 action 精确匹配，total 与筛选条件一致', async () => {
      const rechargeRes = await app.inject({
        method: 'GET',
        url: `/api/admin/credits/history?userId=${userAId}&action=recharge`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(rechargeRes.statusCode).toBe(200);
      const rechargeData = rechargeRes.json().data;
      expect(rechargeData.total).toBe(2);
      expect(rechargeData.items).toHaveLength(2);
      expect(rechargeData.items.every((item: { action: string }) => item.action === 'recharge')).toBe(true);
      expect(rechargeData.items.map((item: { description: string }) => item.description)).toEqual(
        expect.arrayContaining(['今天充值', '历史旧值充值'])
      );

      const refundRes = await app.inject({
        method: 'GET',
        url: `/api/admin/credits/history?userId=${userAId}&action=refund`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(refundRes.statusCode).toBe(200);
      expect(refundRes.json().data.total).toBe(1);
      expect(refundRes.json().data.items[0].action).toBe('refund');
    });

    it('dateRange 与 startDate/endDate 筛选各自生效且显式日期覆盖 dateRange', async () => {
      const todayRes = await app.inject({
        method: 'GET',
        url: `/api/admin/credits/history?userId=${userAId}&dateRange=today`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(todayRes.statusCode).toBe(200);
      expect(todayRes.json().data.total).toBe(3);

      const yesterdayRes = await app.inject({
        method: 'GET',
        url: `/api/admin/credits/history?userId=${userAId}&dateRange=yesterday`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(yesterdayRes.statusCode).toBe(200);
      expect(yesterdayRes.json().data.total).toBe(1);
      expect(yesterdayRes.json().data.items[0].description).toBe('昨天退还');

      const customRes = await app.inject({
        method: 'GET',
        url: `/api/admin/credits/history?userId=${userAId}&dateRange=today&startDate=2025-05-10&endDate=2025-05-12`,
        headers: { cookie: `token=${adminToken}` },
      });
      expect(customRes.statusCode).toBe(200);
      expect(customRes.json().data.total).toBe(1);
      expect(customRes.json().data.items[0].description).toBe('固定日期范围内');
    });
  });

  // ========================================================
  // 2. GET /api/users/me/credits
  // ========================================================
  describe('GET /api/users/me/credits', () => {
    it('未登录返回 401', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/users/me/credits' });
      expect(res.statusCode).toBe(401);
    });

    it('非法 limit 返回 400', async () => {
      for (const bad of ['0', '101', 'abc', '1.5']) {
        const res = await app.inject({
          method: 'GET',
          url: `/api/users/me/credits?limit=${bad}`,
          headers: { cookie: `token=${userAToken}` },
        });
        expect(res.statusCode).toBe(400);
      }
    });

    it('普通用户只拿到自己的积分流水，缺省 limit=5、最近在前、不含 username、旧值 add 映射为 recharge', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/users/me/credits',
        headers: { cookie: `token=${userAToken}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.success).toBe(true);
      expect(body.data.items).toHaveLength(5);
      for (const item of body.data.items) {
        expect(item.user_id).toBe(userAId);
        expect(item).not.toHaveProperty('username');
        expect(item.action).not.toBe('add');
      }
      expect(body.data.items[0].description).toBe('今天充值');
      expect(body.data.items[1].action).toBe('recharge');

      // 用户 B 只能看到自己那 1 条
      const resB = await app.inject({
        method: 'GET',
        url: '/api/users/me/credits?limit=10',
        headers: { cookie: `token=${userBToken}` },
      });
      expect(resB.statusCode).toBe(200);
      expect(resB.json().data.items).toHaveLength(1);
      expect(resB.json().data.items[0].user_id).toBe(userBId);
    });
  });

  // ========================================================
  // 3. GET /api/users/me/stats
  // ========================================================
  describe('GET /api/users/me/stats', () => {
    it('未登录返回 401', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/users/me/stats' });
      expect(res.statusCode).toBe(401);
    });

    it('无效令牌返回 401', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/users/me/stats',
        headers: { cookie: 'token=invalid.jwt.token' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('普通用户只拿到自己的会话统计，不包含其他用户的会话', async () => {
      const resA = await app.inject({
        method: 'GET',
        url: '/api/users/me/stats',
        headers: { cookie: `token=${userAToken}` },
      });
      expect(resA.statusCode).toBe(200);
      expect(resA.json()).toEqual({
        success: true,
        data: {
          total_sessions: 2,
          total_duration: 300,
          total_credits_used: 5,
        },
      });

      const resB = await app.inject({
        method: 'GET',
        url: '/api/users/me/stats',
        headers: { cookie: `token=${userBToken}` },
      });
      expect(resB.statusCode).toBe(200);
      expect(resB.json().data).toEqual({
        total_sessions: 1,
        total_duration: 600,
        total_credits_used: 10,
      });
    });
  });

  // ========================================================
  // 4. GET /api/users/me/api-key
  // ========================================================
  describe('GET /api/users/me/api-key', () => {
    it('未登录返回 401', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/users/me/api-key' });
      expect(res.statusCode).toBe(401);
    });

    it('无效令牌返回 401', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/users/me/api-key',
        headers: { cookie: 'token=invalid.jwt.token' },
      });
      expect(res.statusCode).toBe(401);
    });

    it('普通用户拿到自己的 API Key 且 data 里只有 api_key 字段', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/users/me/api-key',
        headers: { cookie: `token=${userAToken}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.success).toBe(true);
      expect(Object.keys(body.data)).toEqual(['api_key']);
      expect(body.data.api_key).toBe(userAApiKey);
    });

    it('没有 API Key 的用户返回 api_key: null', async () => {
      const res = await app.inject({
        method: 'GET',
        url: '/api/users/me/api-key',
        headers: { cookie: `token=${noKeyToken}` },
      });
      expect(res.statusCode).toBe(200);
      const body = res.json();
      expect(body.success).toBe(true);
      expect(Object.keys(body.data)).toEqual(['api_key']);
      expect(body.data.api_key).toBeNull();
    });
  });
});
