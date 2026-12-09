import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { randomUUID } from 'crypto';
import type { FastifyInstance } from 'fastify';
import { buildManager } from '../../../../manager/app.js';
import { generateToken } from '../../../../utils/auth.js';
import { db, initDatabase } from '../../../../config/database.js';
import { UserModel } from '../../../../models/user.model.js';
import { UserRole, SessionStatus } from '../../../../shared/types/index.js';
import { hashPassword } from '../../../../utils/auth.js';

// graceful-shutdown 全局只能装一次进程信号处理器，它和这里要测的统计接口无关
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

/**
 * GET /api/admin/sessions/stats：改 SQL 聚合后同一批固定数据的结果必须和改之前完全一致。
 * 夹具用固定的历史日期（2025-06-01 ～ 03），与单测库里其他用例的「今天」数据天然隔离；
 * 期望值是在改动前的实现上跑出来的（行为锚点），聚合改造后必须逐项相等。
 */
describe('console-api GET /api/admin/sessions/stats（聚合口径一致）', () => {
  let app: FastifyInstance;
  let adminToken: string;

  const TS = Date.now();
  const PASSWORD = 'password123';
  const usernames = [`b04_stats_u1_${TS}`, `b04_stats_u2_${TS}`, `b04_stats_u3_${TS}`];
  const userIds: number[] = [];
  const sessionIds: string[] = [];

  function localDate(day: number, hour = 10): Date {
    return new Date(2025, 5, day, hour, 0, 0); // 2025-06-XX 本地时区
  }

  async function insertStatSession(
    userIdNum: number,
    createdAt: Date,
    status: SessionStatus,
    duration: number,
    creditsUsed: number
  ) {
    const id = randomUUID();
    sessionIds.push(id);
    await db('sessions').insert({
      id,
      user_id: userIdNum,
      machine_id: null,
      port: null,
      status,
      options: null,
      start_time: createdAt,
      created_at: createdAt,
      updated_at: createdAt,
      duration,
      credits_used: creditsUsed,
    });
  }

  beforeAll(async () => {
    app = await buildManager();
    await initDatabase();
    await app.ready();

    const admin = await UserModel.create({
      username: `b04_stats_admin_${TS}`,
      password: await hashPassword(PASSWORD),
      role: UserRole.ADMIN,
    });
    adminToken = generateToken({ id: admin!.id, username: admin!.username, role: UserRole.ADMIN });

    for (const username of usernames) {
      const user = await UserModel.create({
        username,
        password: await hashPassword(PASSWORD),
        role: UserRole.USER,
      });
      userIds.push(user!.id);
    }

    // 3 个用户、跨 3 个日期、覆盖六种状态。插入顺序固定（老实现按首次出现顺序返回 byUser）
    await insertStatSession(userIds[0]!, localDate(1), SessionStatus.CREATED, 0, 0); // u1 #1
    await insertStatSession(userIds[0]!, localDate(2), SessionStatus.CONNECTED, 300, 5); // u1 #2
    await insertStatSession(userIds[0]!, localDate(3), SessionStatus.ERROR, 120, 2); // u1 #3
    await insertStatSession(userIds[1]!, localDate(1), SessionStatus.COMPLETED, 600, 10); // u2 #1
    await insertStatSession(userIds[1]!, localDate(3), SessionStatus.DISCONNECTED, 900, 15); // u2 #2
    await insertStatSession(userIds[2]!, localDate(2), SessionStatus.EXPIRED, 450, 7); // u3 #1
  });

  afterAll(async () => {
    await db('sessions').whereIn('id', sessionIds).del();
    await db('users').whereIn('id', userIds).del();
    await db('users').where('username', `b04_stats_admin_${TS}`).del();
    await app.close();
  });

  async function fetchStats(query: string) {
    const res = await app.inject({
      method: 'GET',
      url: `/api/admin/sessions/stats${query}`,
      headers: { cookie: `token=${adminToken}` },
    });
    expect(res.statusCode, res.payload).toBe(200);
    return res.json().data;
  }

  it('全区间（06-01 ～ 06-03）：八个字段与改之前的内存实现逐项相等', async () => {
    const stats = await fetchStats('?startDate=2025-06-01&endDate=2025-06-03');

    expect(stats.total).toBe(6);
    expect(stats.active).toBe(2); // created + connected
    expect(stats.ended).toBe(3); // disconnected + expired + completed
    expect(stats.error).toBe(1);
    expect(stats.totalCreditsUsed).toBe(39);
    expect(stats.totalDuration).toBe(2370);
    expect(stats.avgDuration).toBe(395); // Math.round(2370 / 6)，公式不变
    expect(stats.byUser).toEqual([
      { user_id: userIds[0], username: usernames[0], sessionCount: 3, creditsUsed: 7 },
      { user_id: userIds[1], username: usernames[1], sessionCount: 2, creditsUsed: 25 },
      { user_id: userIds[2], username: usernames[2], sessionCount: 1, creditsUsed: 7 },
    ]);
  });

  it('子区间（从 06-02 起、到 06-03 止）：过滤后的统计同样逐项相等', async () => {
    // endDate 封顶：窗口不封顶时，单测共享库里任何现代日期的遗留会话（别的文件没清干净）
    // 都会掉进 [06-02, ∞) 让 total 多 1；这里测的是子区间过滤，封顶后与库状态解耦。
    const stats = await fetchStats('?startDate=2025-06-02&endDate=2025-06-03');

    expect(stats.total).toBe(4);
    expect(stats.active).toBe(1);
    expect(stats.ended).toBe(2);
    expect(stats.error).toBe(1);
    expect(stats.totalCreditsUsed).toBe(29);
    expect(stats.totalDuration).toBe(1770);
    expect(stats.avgDuration).toBe(443); // Math.round(1770 / 4)
    expect(stats.byUser).toEqual([
      { user_id: userIds[0], username: usernames[0], sessionCount: 2, creditsUsed: 7 },
      { user_id: userIds[1], username: usernames[1], sessionCount: 1, creditsUsed: 15 },
      { user_id: userIds[2], username: usernames[2], sessionCount: 1, creditsUsed: 7 },
    ]);
  });

  it('byUser 取会话数最多的前 10 个（超过 10 个用户时截断，按会话数降序、并列按 user_id 升序）', async () => {
    // 再造 11 个只有 1 条会话的用户，u1（3 条）仍然最多
    const extraUserIds: number[] = [];
    const extraSessionIds: string[] = [];
    try {
      for (let i = 0; i < 11; i++) {
        const user = await UserModel.create({
          username: `b04_stats_extra_${TS}_${i}`,
          password: await hashPassword(PASSWORD),
          role: UserRole.USER,
        });
        extraUserIds.push(user!.id);
        const id = randomUUID();
        extraSessionIds.push(id);
        await db('sessions').insert({
          id,
          user_id: user!.id,
          machine_id: null,
          port: null,
          status: SessionStatus.COMPLETED,
          options: null,
          start_time: localDate(1),
          created_at: localDate(1),
          updated_at: localDate(1),
          duration: 0,
          credits_used: 0,
        });
      }

      const stats = await fetchStats('?startDate=2025-06-01&endDate=2025-06-03');
      expect(stats.byUser.length).toBe(10);
      expect(stats.byUser[0].user_id).toBe(userIds[0]);
      expect(stats.byUser[0].sessionCount).toBe(3);
      // 并列 1 条的按 user_id 升序：先出现的用户排前面
      const tailIds = stats.byUser.slice(1).map((row: { user_id: number }) => row.user_id);
      const expectedTail = [userIds[1]!, userIds[2]!, ...extraUserIds.slice(0, 7)].sort((a, b) => a - b);
      expect(tailIds).toEqual(expectedTail);
    } finally {
      await db('sessions').whereIn('id', extraSessionIds).del();
      await db('users').whereIn('id', extraUserIds).del();
    }
  });
});
