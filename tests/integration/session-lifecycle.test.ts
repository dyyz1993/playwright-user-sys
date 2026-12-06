/**
 * 会话生命周期集成测试
 * 测试会话从创建到销毁的完整生命周期
 *
 * INT-LIFECYCLE-001: 创建会话
 * INT-LIFECYCLE-002: 会话连接
 * INT-LIFECYCLE-003: 会话断开
 * INT-LIFECYCLE-004: 会话过期
 * INT-LIFECYCLE-005: 会话错误处理
 * INT-LIFECYCLE-006: 会话完成
 * INT-LIFECYCLE-007: 会话活动时间更新
 * INT-LIFECYCLE-008: 会话选项持久化
 * INT-LIFECYCLE-009: 会话查询和过滤
 * INT-LIFECYCLE-010: 会话统计
 * INT-LIFECYCLE-011: 用户会话列表
 * INT-LIFECYCLE-012: 机器会话列表
 * INT-LIFECYCLE-013: 活跃会话监控
 * INT-LIFECYCLE-014: 会话详情
 * INT-LIFECYCLE-015: 会话清理
 * INT-LIFECYCLE-016: 机器离线时的会话结算（issue #69）
 * INT-LIFECYCLE-017: 创建后从未接入的会话超时结算
 * INT-LIFECYCLE-018: 机器上报 closed + reason（空闲被回收）按过期结算，带原因且只结算一次
 *
 * 会话已结束后再连 WebSocket（issue #108）——下面第二个 describe，起真实的管理端 + 机器端：
 * INT-LIFECYCLE-019: 释放后的会话经管理端重连 → 握手拿到 410 + 约定的头（保活期内机器端回，过了保活期管理端回）
 * INT-LIFECYCLE-020: 释放后的会话直连机器端代理 → 握手拿到 410（session_not_found）
 * INT-LIFECYCLE-021: 保活期内的 disconnected 重连仍然成功（101）
 */

import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach } from 'vitest';
import WebSocket from 'ws';
import type { IncomingMessage } from 'http';

describe('会话生命周期集成测试', () => {
  let testUser: any;
  let testMachine: any;
  let SessionModel: any;
  let SessionStatus: any;
  let createTestUser: any;
  let createTestMachine: any;
  let clearTables: any;
  let getFreePort: any;
  let db: any;
  let initDatabase: any;
  let runMigrations: any;

  beforeAll(async () => {
    // Dynamic imports to avoid premature dependency loading
    const sessionModule = await import('../../src/models/session/index.js');
    SessionModel = sessionModule.SessionModel;

    const typesModule = await import('../../src/shared/types/index.js');
    SessionStatus = typesModule.SessionStatus;

    const factoriesModule = await import('../helpers/factories.js');
    createTestUser = factoriesModule.createTestUser;
    createTestMachine = factoriesModule.createTestMachine;

    const databaseHelperModule = await import('../helpers/database.js');
    clearTables = databaseHelperModule.clearTables;

    const portsModule = await import('../helpers/ports.js');
    getFreePort = portsModule.getFreePort;

    const configModule = await import('../../src/config/database.js');
    db = configModule.db;
    initDatabase = configModule.initDatabase;

    const migrationsModule = await import('../../src/models/migrations.js');
    runMigrations = migrationsModule.runMigrations;

    // 初始化数据库连接和迁移
    await initDatabase();
    await runMigrations();

    // 清理数据库
    await clearTables('sessions', 'users', 'machines');

    // 创建测试用户
    testUser = await createTestUser({ credits: 100 });

    // 创建测试机器
    testMachine = await createTestMachine();
  });

  afterAll(async () => {
    // 清理数据库
    await clearTables('sessions', 'users', 'machines');
  });

  beforeEach(async () => {
    // 每个测试前清理会话表
    await clearTables('sessions');
  });

  /**
   * INT-LIFECYCLE-001: 创建会话
   * 测试能够成功创建会话并设置正确的初始状态
   */
  it('INT-LIFECYCLE-001: 应该能成功创建会话', async () => {
    const session = await SessionModel.create({
      user_id: testUser.id,
      machine_id: testMachine.id,
      port: await getFreePort(),
    });

    expect(session).toHaveProperty('id');
    expect(session).toHaveProperty('user_id', testUser.id);
    expect(session).toHaveProperty('machine_id', testMachine.id);
    expect(session).toHaveProperty('status', SessionStatus.CREATED);
    expect(session).toHaveProperty('start_time');
    expect(session.start_time).toBeTruthy();
    expect(session.end_time).toBeNull();
  });

  /**
   * INT-LIFECYCLE-002: 会话连接
   * 测试能够将会话标记为已连接状态
   */
  it('INT-LIFECYCLE-002: 应该能将会话标记为已连接', async () => {
    const session = await SessionModel.create({
      user_id: testUser.id,
      machine_id: testMachine.id,
      port: await getFreePort(),
    });

    const connectedSession = await SessionModel.markConnected(session!.id);

    expect(connectedSession).toBeTruthy();
    expect(connectedSession).toHaveProperty('status', SessionStatus.CONNECTED);
  });

  /**
   * INT-LIFECYCLE-003: 会话断开
   * 测试能够将会话标记为已断开状态并计算时长和积分
   */
  it('INT-LIFECYCLE-003: 应该能将会话标记为已断开', async () => {
    const session = await SessionModel.create({
      user_id: testUser.id,
      machine_id: testMachine.id,
      port: await getFreePort(),
    });

    await SessionModel.markConnected(session!.id);

    // 等待一段时间
    await new Promise((resolve) => setTimeout(resolve, 1000));

    const disconnectedSession = await SessionModel.markDisconnected(session!.id, 0);

    expect(disconnectedSession).toBeTruthy();
    expect(disconnectedSession).toHaveProperty('status', SessionStatus.DISCONNECTED);
    expect(disconnectedSession).toHaveProperty('end_time');
    expect(disconnectedSession.end_time).toBeTruthy();
    expect(disconnectedSession?.duration).toBeGreaterThanOrEqual(1);
    expect(disconnectedSession?.credits_used).toBeGreaterThanOrEqual(1);
  });

  /**
   * INT-LIFECYCLE-004: 会话过期
   * 测试能够将超时的会话标记为过期状态
   */
  it('INT-LIFECYCLE-004: 应该能将会话标记为过期', async () => {
    const session = await SessionModel.create({
      user_id: testUser.id,
      machine_id: testMachine.id,
      port: await getFreePort(),
    });

    await SessionModel.markConnected(session!.id);

    // 等待一段时间
    await new Promise((resolve) => setTimeout(resolve, 1000));

    const expiredSession = await SessionModel.markExpired(session!.id, 120);

    expect(expiredSession).toBeTruthy();
    expect(expiredSession).toHaveProperty('status', SessionStatus.EXPIRED);
    expect(expiredSession).toHaveProperty('end_time');
    expect(expiredSession.end_time).toBeTruthy();
    expect(expiredSession?.duration).toBe(120);
    expect(expiredSession?.credits_used).toBe(2); // 120 秒 = 2 分钟
  });

  /**
   * INT-LIFECYCLE-005: 会话错误处理
   * 测试能够将出错的会话标记为错误状态
   */
  it('INT-LIFECYCLE-005: 应该能将会话标记为错误', async () => {
    const session = await SessionModel.create({
      user_id: testUser.id,
      machine_id: testMachine.id,
      port: await getFreePort(),
    });

    await SessionModel.markConnected(session!.id);

    // 等待一段时间
    await new Promise((resolve) => setTimeout(resolve, 1000));

    const errorSession = await SessionModel.markError(session!.id, 60);

    expect(errorSession).toBeTruthy();
    expect(errorSession).toHaveProperty('status', SessionStatus.ERROR);
    expect(errorSession).toHaveProperty('end_time');
    expect(errorSession.end_time).toBeTruthy();
    expect(errorSession?.duration).toBe(60);
    expect(errorSession?.credits_used).toBe(1); // 60 秒 = 1 分钟
  });

  /**
   * INT-LIFECYCLE-006: 会话完成
   * 测试能够正常完成会话（相当于断开）
   */
  it('INT-LIFECYCLE-006: 应该能正常完成会话', async () => {
    const session = await SessionModel.create({
      user_id: testUser.id,
      machine_id: testMachine.id,
      port: await getFreePort(),
    });

    await SessionModel.markConnected(session!.id);

    // 等待一段时间
    await new Promise((resolve) => setTimeout(resolve, 1000));

    // 使用断开来表示完成
    const completedSession = await SessionModel.markDisconnected(session!.id, 0);

    expect(completedSession).toBeTruthy();
    expect(completedSession).toHaveProperty('status', SessionStatus.DISCONNECTED);
    expect(completedSession).toHaveProperty('end_time');
    expect(completedSession.end_time).toBeTruthy();
  });

  /**
   * INT-LIFECYCLE-007: 会话活动时间更新
   * 测试能够更新会话的最后活动时间
   */
  it('INT-LIFECYCLE-007: 应该能更新会话活动时间', async () => {
    const session = await SessionModel.create({
      user_id: testUser.id,
      machine_id: testMachine.id,
      port: await getFreePort(),
    });

    // 等待一段时间
    await new Promise((resolve) => setTimeout(resolve, 1000));

    const updatedSession = await SessionModel.updateLastActivity(session!.id);

    expect(updatedSession).toBeTruthy();
    expect(updatedSession).toHaveProperty('last_activity');
    expect(updatedSession.last_activity).toBeTruthy();

    // 验证最后活动时间在会话创建之后
    const lastActivity = new Date(updatedSession!.last_activity!);
    const startTime = new Date(session!.start_time);
    expect(lastActivity.getTime()).toBeGreaterThanOrEqual(startTime.getTime());
  });

  /**
   * INT-LIFECYCLE-008: 会话选项持久化
   * 测试能够正确保存和恢复会话选项
   */
  it('INT-LIFECYCLE-008: 应该能正确保存和恢复会话选项', async () => {
    const options = {
      userAgent: 'test-agent',
      viewport: { width: 1920, height: 1080 },
      proxy: 'http://proxy.example.com:8080',
      cookies: { session: 'test-session' },
      localStorage: { theme: 'dark' },
    };

    const session = await SessionModel.create({
      user_id: testUser.id,
      machine_id: testMachine.id,
      port: await getFreePort(),
      options,
    });

    expect(session).toBeTruthy();
    expect(session).toHaveProperty('options');
    expect(session?.options).toEqual(options);

    // 从数据库读取并验证选项
    const retrievedSession = await SessionModel.findById(session!.id);
    expect(retrievedSession?.options).toEqual(options);
  });

  /**
   * INT-LIFECYCLE-009: 会话查询和过滤
   * 测试能够正确查询和过滤会话
   */
  it('INT-LIFECYCLE-009: 应该能正确查询和过滤会话', async () => {
    // 创建多个会话
    const sessions: any[] = [];
    for (let i = 0; i < 5; i++) {
      const session = await SessionModel.create({
        user_id: testUser.id,
        machine_id: testMachine.id,
        port: await getFreePort(),
      });
      sessions.push(session);

      // 标记前 2 个会话为已断开 (索引 0 和 1)
      if (i < 2) {
        await SessionModel.markDisconnected(session.id, 60);
      }
    }

    // 查询所有会话
    const allSessions = await SessionModel.findAll();
    expect(allSessions.items.length).toBe(5);

    // 查询活跃会话 (索引 2, 3, 4 未断开)
    const activeSessions = await SessionModel.findActiveSessions();
    expect(activeSessions.length).toBe(3);

    // 分页查询
    const paginatedSessions = await SessionModel.paginate(1, 2);
    expect(paginatedSessions.items.length).toBe(2);
    expect(paginatedSessions.total).toBe(5);
  });

  /**
   * INT-LIFECYCLE-010: 会话统计
   * 测试能够获取准确的会话统计数据
   */
  it('INT-LIFECYCLE-010: 应该能获取准确的会话统计', async () => {
    // 创建多个会话
    const sessions: any[] = [];
    for (let i = 0; i < 5; i++) {
      const session = await SessionModel.create({
        user_id: testUser.id,
        machine_id: testMachine.id,
        port: await getFreePort(),
      });
      sessions.push(session);

      if (i < 3) {
        await SessionModel.markConnected(session.id);
        await SessionModel.markDisconnected(session.id, 60 * (i + 1));
      }
    }

    // 获取用户会话统计
    const stats = await SessionModel.getUserSessionStats(testUser.id);

    expect(stats.total_sessions).toBe(5);
    expect(stats.total_duration).toBeGreaterThanOrEqual(60); // At least 60 seconds (1 minute * 1)
    expect(stats.total_credits_used).toBeGreaterThanOrEqual(1); // At least 1 credit
  });

  /**
   * INT-LIFECYCLE-011: 用户会话列表
   * 测试能够获取特定用户的所有会话
   */
  it('INT-LIFECYCLE-011: 应该能获取用户的所有会话', async () => {
    // 创建多个会话
    for (let i = 0; i < 3; i++) {
      await SessionModel.create({
        user_id: testUser.id,
        machine_id: testMachine.id,
        port: await getFreePort(),
      });
    }

    // 获取用户的所有会话
    const userSessions = await SessionModel.findByUserId(testUser.id);
    expect(userSessions.items.length).toBe(3);

    // 分页查询
    const page1 = await SessionModel.findByUserId(testUser.id, { page: 1, limit: 2 });
    expect(page1.items.length).toBe(2);
    expect(page1.total).toBe(3);
  });

  /**
   * INT-LIFECYCLE-012: 机器会话列表
   * 测试能够获取特定机器上的所有会话
   */
  it('INT-LIFECYCLE-012: 应该能获取机器上的所有会话', async () => {
    // 创建多个会话
    for (let i = 0; i < 3; i++) {
      const session = await SessionModel.create({
        user_id: testUser.id,
        machine_id: testMachine.id,
        port: await getFreePort(),
      });
      await SessionModel.markConnected(session.id);
    }

    // 获取机器上的活跃会话
    const machineSessions = await SessionModel.findActiveSessionsByMachineId(testMachine.id);
    expect(machineSessions.length).toBe(3);

    // 获取机器上的所有会话
    const allMachineSessions = await SessionModel.findByMachineId(testMachine.id);
    expect(allMachineSessions.length).toBe(3);
  });

  /**
   * INT-LIFECYCLE-013: 活跃会话监控
   * 测试能够监控和统计活跃会话
   */
  it('INT-LIFECYCLE-013: 应该能监控活跃会话', async () => {
    // 创建活跃会话
    const activeSessionIds: string[] = [];
    for (let i = 0; i < 3; i++) {
      const session = await SessionModel.create({
        user_id: testUser.id,
        machine_id: testMachine.id,
        port: await getFreePort(),
      });
      await SessionModel.markConnected(session.id);
      activeSessionIds.push(session.id);
    }

    // 创建已断开会话
    const disconnectedSession = await SessionModel.create({
      user_id: testUser.id,
      machine_id: testMachine.id,
      port: await getFreePort(),
    });
    await SessionModel.markDisconnected(disconnectedSession.id, 60);

    // 统计活跃会话
    const activeCount = await SessionModel.countActiveSessions();
    expect(activeCount).toBe(3);

    // 获取所有活跃会话
    const activeSessions = await SessionModel.findActiveSessions();
    expect(activeSessions.length).toBe(3);
  });

  /**
   * INT-LIFECYCLE-014: 会话详情
   * 测试能够获取包含用户和机器信息的会话详情
   */
  it('INT-LIFECYCLE-014: 应该能获取会话详情', async () => {
    const session = await SessionModel.create({
      user_id: testUser.id,
      machine_id: testMachine.id,
      port: await getFreePort(),
    });

    // 获取会话详情
    const detail = await SessionModel.getDetailById(session!.id);

    expect(detail).toBeTruthy();
    expect(detail).toHaveProperty('id', session!.id);
    expect(detail).toHaveProperty('username', testUser.username);
    // machine_name 实际是 machines.hostname，不是 machines.name
    expect(detail).toHaveProperty('machine_name', testMachine.hostname);
  });

  /**
   * INT-LIFECYCLE-015: 会话清理
   * INT-LIFECYCLE-016: 机器离线时的会话结算（issue #69）
   * 测试能够清理超时会话
   */
  it('INT-LIFECYCLE-015: 应该能清理超时会话', { timeout: 70000 }, async () => {
    // 创建会话
    const session = await SessionModel.create({
      user_id: testUser.id,
      machine_id: testMachine.id,
      port: await getFreePort(),
    });

    await SessionModel.markConnected(session!.id);

    // 手动设置会话开始时间为过去（模拟超时）
    const pastTime = new Date(Date.now() - 3600000); // 1 小时前
    await db('sessions').where({ id: session!.id }).update({ start_time: pastTime });

    // 检查并标记超时会话（超时时间设置为 30 分钟）
    const expiredCount = await SessionModel.checkExpiredSessions(1800000);

    expect(expiredCount).toBeGreaterThanOrEqual(1);

    // 验证会话已被标记为过期
    const expiredSession = await SessionModel.findById(session!.id);
    expect(expiredSession).toHaveProperty('status', SessionStatus.EXPIRED);
  });

  /**
   * INT-LIFECYCLE-016: 机器离线时的会话结算
   * 活跃会话（created / connected）被结算为 error 且写入 end_time，
   * 早已结束的历史会话一字未改，用户点数只按差额扣一次
   */
  it('INT-LIFECYCLE-016: 机器离线应只结算活跃会话且只扣一次点', async () => {
    const offlineModule = await import('../../src/services/machine-offline.service.js');
    const handleMachineOfflineSessions = offlineModule.handleMachineOfflineSessions;
    const REASON = '机器离线：集成测试';

    const created = await SessionModel.create({
      user_id: testUser.id,
      machine_id: testMachine.id,
      port: await getFreePort(),
    });
    const connected = await SessionModel.create({
      user_id: testUser.id,
      machine_id: testMachine.id,
      port: await getFreePort(),
    });
    await SessionModel.markConnected(connected!.id);
    // 早已 error 的历史会话
    const historical = await SessionModel.create({
      user_id: testUser.id,
      machine_id: testMachine.id,
      port: await getFreePort(),
    });
    await SessionModel.markError(historical!.id, 60);

    // 把两条活跃会话的开始时间拨到过去，保证有时长和点数可结算
    const past = new Date(Date.now() - 120000);
    await db('sessions').whereIn('id', [created!.id, connected!.id]).update({ start_time: past });

    const historyBefore = await db('sessions').where({ id: historical!.id }).first();
    const creditsBefore = Number((await db('users').where({ id: testUser.id }).first()).credits);
    const lastHistoryId = (await db('credit_history').max('id as maxId').first()).maxId || 0;

    const count = await handleMachineOfflineSessions(testMachine.id, REASON, { force: true });

    expect(count).toBe(2);

    for (const id of [created!.id, connected!.id]) {
      const row = await db('sessions').where({ id }).first();
      expect(row.status).toBe(SessionStatus.ERROR);
      expect(row.error_message).toBe(REASON);
      expect(row.end_time).toBeTruthy();
      expect(row.disconnected_at).toBeNull();
      expect(Number(row.credits_used)).toBeGreaterThanOrEqual(1);
    }

    // 历史会话一字未改
    const historyAfter = await db('sessions').where({ id: historical!.id }).first();
    expect(historyAfter).toEqual(historyBefore);

    // 点数 = 扣除两条会话的 credits_used 之和，且 credit_history 恰好新增两条
    const settledRows = await db('sessions').whereIn('id', [created!.id, connected!.id]);
    const expectedDeducted = settledRows.reduce(
      (sum: number, r: { credits_used: number | string }) => sum + Number(r.credits_used),
      0
    );
    const creditsAfter = Number((await db('users').where({ id: testUser.id }).first()).credits);
    expect(creditsBefore - creditsAfter).toBe(expectedDeducted);

    const newHistory = await db('credit_history').where('id', '>', lastHistoryId);
    expect(newHistory.length).toBe(2);

    // 幂等：再次触发没有新的结算、没有新的扣点
    expect(await handleMachineOfflineSessions(testMachine.id, REASON, { force: true })).toBe(0);
    expect(Number((await db('users').where({ id: testUser.id }).first()).credits)).toBe(creditsAfter);
    expect((await db('credit_history').where('id', '>', lastHistoryId)).length).toBe(2);
  });

  /**
   * INT-LIFECYCLE-017: 创建后从未接入的会话超时结算
   * expireUnconnectedSessions 把超龄的 created 会话结算为 expired，且只结算一次
   */
  it('INT-LIFECYCLE-017: 创建后从未接入的会话超时后应被结算为 expired 且只结算一次', async () => {
    const sessionModule = await import('../../src/models/session/index.js');
    const timeoutModule = await import('../../src/services/session-timeout.service.js');
    const typesModule = await import('../../src/shared/types/index.js');
    const SessionStatusTyped = typesModule.SessionStatus;

    // 前面的用例留下了一些 created 状态的会话。本用例是最后一个，直接把它们标成已完成（不走结算、不扣点），
    // 这样巡检只会命中下面这一条，断言不受本文件跑了多久影响
    await db('sessions')
      .where({ user_id: testUser.id, status: SessionStatusTyped.CREATED })
      .update({ status: SessionStatusTyped.COMPLETED, updated_at: new Date() });

    const session = await SessionModel.create({
      user_id: testUser.id,
      machine_id: testMachine.id,
      port: await getFreePort(),
    });
    // 手动把创建时间和开始时间一起挪到过去（模拟从未接入的超时会话）。
    // 只挪 created_at 不行：结算时长按 start_time 算，start_time 还是「刚刚」时只有零点几秒；
    // 而 MySQL 存 datetime 会四舍五入到秒，start_time 甚至可能比结算时刻还晚，时长和点数都会被算成 0
    const pastTime = new Date(Date.now() - 20 * 1000); // 20 秒前
    await db('sessions').where({ id: session!.id }).update({ created_at: pastTime, start_time: pastTime });

    // 先把查询执行完再取 length（查询构造器上没有 length）
    const countHistory = async () => (await db('credit_history').where({ user_id: testUser.id })).length;

    // 超时阈值显式传 15 秒：会话只回拨 20 秒，心跳对账（3 分钟宽限）和后台巡检（默认 5 分钟）都碰不到它，
    // 结果不受正在运行的定时器影响
    const expiredCount = await timeoutModule.expireUnconnectedSessions({ timeoutMs: 15000 });

    expect(expiredCount).toBe(1);

    const expiredSession = await sessionModule.SessionModel.findById(session!.id);
    expect(expiredSession?.status).toBe(SessionStatusTyped.EXPIRED);
    expect(expiredSession?.end_time).toBeTruthy();
    // 时长按开始时间算（库里只精确到秒），20 秒的会话收 1 点
    expect(expiredSession?.duration).toBeGreaterThanOrEqual(19);
    expect(expiredSession?.duration).toBeLessThanOrEqual(22);
    expect(expiredSession?.credits_used).toBe(1);
    // 点数监控（每 5 秒）可能刚好先按墙钟记过这 1 点：那时结算不再重复扣，也就没有新的流水。
    // 这里只保证「只结算一次」，不依赖流水一定新增一行
    const historyAfterFirst = await countHistory();

    // 只结算一次：再次巡检不再命中，结束时间与积分流水都不变
    const expiredAgain = await timeoutModule.expireUnconnectedSessions({ timeoutMs: 15000 });
    expect(expiredAgain).toBe(0);

    const settledSession = await sessionModule.SessionModel.findById(session!.id);
    expect(settledSession?.status).toBe(SessionStatusTyped.EXPIRED);
    expect(settledSession?.end_time).toEqual(expiredSession?.end_time);
    expect(await countHistory()).toBe(historyAfterFirst);
  });

  /**
   * INT-LIFECYCLE-018: 机器上报 closed + reason=idle_timeout（issue #100 / #101）
   * 空闲被回收的会话按过期结算：状态 expired、error_message 是原因、instance_count 只递减一次、
   * 只发一条 session.expired 且带 reason；重复上报不重复扣费、不重复发事件。
   * 用真实的 MySQL + 真实的 SessionModel / settleExpiredSession（handleSessionStatus 的 closed 分支走的就是它）
   */
  it('INT-LIFECYCLE-018: 机器上报 closed + reason=idle_timeout 时按过期结算，带原因且只结算一次', async () => {
    const timeoutModule = await import('../../src/services/session-timeout.service.js');
    const typesModule = await import('../../src/shared/types/index.js');
    const SessionStatusTyped = typesModule.SessionStatus;
    const REASON = 'idle_timeout';

    // 前面的用例留下了 created / completed 的会话行：这里只按会话 id 断言，不受它们影响
    const session = await SessionModel.create({
      user_id: testUser.id,
      machine_id: testMachine.id,
      port: await getFreePort(),
    });
    await SessionModel.markConnected(session!.id);
    // 开始时间拨到 20 秒前：结算按 start_time 算墙钟时长（MySQL 的 datetime 四舍五入到秒，断言留 ±2 秒余量）
    const pastTime = new Date(Date.now() - 20 * 1000);
    await db('sessions').where({ id: session!.id }).update({ start_time: pastTime });
    await db('machines').where({ id: testMachine.id }).update({ instance_count: 1 });

    const userBefore = await db('users').where({ id: testUser.id }).first();
    const originalWebhookUrl = userBefore.webhook_url;
    // webhook 事件只对配置了 webhook_url 的用户创建
    await db('users').where({ id: testUser.id }).update({ webhook_url: 'http://127.0.0.1:9/webhook' });

    const sessionEvents = async () => {
      const rows = await db('webhook_events')
        .where({ user_id: testUser.id, event_type: 'session.expired' })
        .orderBy('id', 'asc');
      return rows.filter((row: { payload: unknown }) => JSON.stringify(row.payload).includes(session!.id));
    };
    const countHistory = async () => (await db('credit_history').where({ user_id: testUser.id })).length;

    try {
      // 机器端已自行关闭浏览器：notifyMachine=false；duration 传 0 = 按 start_time 算
      const settled = await timeoutModule.settleExpiredSession(
        { id: session!.id, user_id: testUser.id, machine_id: testMachine.id },
        { duration: 0, notifyMachine: false, reason: REASON }
      );

      expect(settled).toBe(true);

      const row = await db('sessions').where({ id: session!.id }).first();
      expect(row.status).toBe(SessionStatusTyped.EXPIRED);
      expect(row.error_message).toBe(REASON);
      expect(row.end_time).toBeTruthy();
      expect(Number(row.duration)).toBeGreaterThanOrEqual(18);
      expect(Number(row.duration)).toBeLessThanOrEqual(22);
      expect(Number(row.credits_used)).toBe(1);

      // instance_count 只递减一次
      const machine = await db('machines').where({ id: testMachine.id }).first();
      expect(Number(machine.instance_count)).toBe(0);

      // 只发一条 session.expired，且带 reason
      const events = await sessionEvents();
      expect(events).toHaveLength(1);
      const payload = typeof events[0].payload === 'string' ? JSON.parse(events[0].payload) : events[0].payload;
      expect(payload).toMatchObject({ session_id: session!.id, duration: Number(row.duration), reason: REASON });

      const creditsAfterFirst = Number((await db('users').where({ id: testUser.id }).first()).credits);
      const historyAfterFirst = await countHistory();

      // 机器端的流消息和回收 RPC 响应可能各上报一次：重复上报不重复扣费、不重复发事件
      const settledAgain = await timeoutModule.settleExpiredSession(
        { id: session!.id, user_id: testUser.id, machine_id: testMachine.id },
        { duration: 0, notifyMachine: false, reason: 'resource_pressure' }
      );

      expect(settledAgain).toBe(false);
      const rowAgain = await db('sessions').where({ id: session!.id }).first();
      expect(rowAgain.status).toBe(SessionStatusTyped.EXPIRED);
      expect(rowAgain.error_message).toBe(REASON);
      expect(rowAgain.end_time).toEqual(row.end_time);
      expect(Number((await db('machines').where({ id: testMachine.id }).first()).instance_count)).toBe(0);
      expect(Number((await db('users').where({ id: testUser.id }).first()).credits)).toBe(creditsAfterFirst);
      expect(await countHistory()).toBe(historyAfterFirst);
      expect(await sessionEvents()).toHaveLength(1);
    } finally {
      await db('users')
        .where({ id: testUser.id })
        .update({ webhook_url: originalWebhookUrl ?? null });
    }
  });
});

interface WsAttempt {
  status: number;
  headers: IncomingMessage['headers'];
  body: string;
  ws?: WebSocket;
}

/**
 * 发一次 WebSocket 升级请求。成功返回 101 和打开的连接；被拒时把 HTTP 响应读回来
 * （`unexpected-response` 就是「服务端没有回 101」）。
 */
function attemptWs(url: string, timeoutMs = 10_000): Promise<WsAttempt> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url);
    let settled = false;
    ws.on('open', () => {
      settled = true;
      resolve({ status: 101, headers: {}, body: '', ws });
    });
    ws.on('unexpected-response', (_request, response) => {
      settled = true;
      const chunks: Buffer[] = [];
      response.on('data', (chunk: Buffer) => chunks.push(chunk));
      response.on('end', () => {
        resolve({
          status: response.statusCode ?? 0,
          headers: response.headers,
          body: Buffer.concat(chunks).toString('utf-8'),
        });
      });
      response.on('error', reject);
    });
    ws.on('error', (error: Error) => {
      if (!settled) reject(error);
    });
    setTimeout(() => {
      if (!settled) {
        settled = true;
        ws.terminate();
        reject(new Error(`连接 ${url.replace(/apiKey=[^&]*/, 'apiKey=***')} 超过 ${timeoutMs}ms 没有结果`));
      }
    }, timeoutMs).unref();
  });
}

function closeWs(ws: WebSocket | undefined): Promise<void> {
  return new Promise((resolve) => {
    if (!ws) return resolve();
    ws.once('close', () => resolve());
    ws.close();
    setTimeout(() => ws.terminate(), 2000).unref();
  });
}

async function waitFor<T>(label: string, probe: () => Promise<T | null | undefined>, timeoutMs = 15_000): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const value = await probe();
    if (value !== null && value !== undefined && value !== false) return value as T;
    if (Date.now() > deadline) throw new Error(`等待「${label}」超时（${timeoutMs}ms）`);
    await new Promise((resolve) => setTimeout(resolve, 250));
  }
}

describe('会话已结束后再连 WebSocket：握手阶段拿到 410（issue #108）', () => {
  // 用上面那个 describe 已经建好结构的测试库（同一个连接）：initDatabase(dbName) 只对 MySQL 切库，
  // 而且已有连接时直接复用，独立库在这里对不上管理端实际用的那个库
  let db: any;
  let machineId: string;
  let testUserId: number;
  let managerApp: {
    listen: (opts: object) => Promise<unknown>;
    close: () => Promise<unknown>;
    inject: (opts: object) => any;
  };
  let managerHttpPort: number;
  let machine: { server: { start: () => Promise<void>; stop: () => Promise<void> }; proxyPort: number };
  let apiKey: string;
  let previousKeepalive: string | undefined;

  async function createSession(): Promise<{ id: string; directUrl: string }> {
    // 机器注册后还要等第一次心跳被管理端处理完才算「已连接」，期间建会话会回 503（最多等 15 秒）
    const response = await waitFor(
      '建会话成功',
      async () => {
        const result = await managerApp.inject({
          method: 'POST',
          url: '/api/sessions',
          headers: { 'x-api-key': apiKey },
          payload: { userAgent: 'lifecycle-410-test' },
        });
        return result.statusCode === 201 ? result : null;
      },
      15000
    );
    expect(response.statusCode, response.body).toBe(201);
    return response.json().data;
  }

  async function releaseSession(sessionId: string): Promise<void> {
    const response = await managerApp.inject({
      method: 'POST',
      url: `/api/sessions/${sessionId}/release`,
      headers: { 'x-api-key': apiKey },
    });
    expect([200, 409], `释放失败: ${response.statusCode} ${response.body}`).toContain(response.statusCode);
  }

  const sessionRow = (sessionId: string) => db('sessions').where({ id: sessionId }).first();

  beforeAll(async () => {
    // 管理端据此判断 disconnected 是否已过保活期；读不到时它一律转发（另有单测）
    previousKeepalive = process.env.DISCONNECTION_TIMEOUT;
    process.env.DISCONNECTION_TIMEOUT = '600000';

    const { createTestUser: createLifecycleTestUser } = await import('../helpers/factories.js');
    const { initDatabase } = await import('../../src/config/database.js');
    // 和上面那个 describe 走同一条建表路径（applySchema，幂等）；单独跑这一段（-t 过滤）时也要有结构
    const { runMigrations } = await import('../../src/models/migrations.js');
    const { buildManager } = await import('../../src/manager/app.js');
    const { MachineServer } = await import('../../src/machine/app.js');
    const { startGrpcServer } = await import('../../src/services/machine-grpc/index.js');
    const { getFreePort } = await import('../helpers/ports.js');

    db = await initDatabase();
    await runMigrations();

    const user = await createLifecycleTestUser({ credits: 10000 });
    testUserId = user.id;
    apiKey = user.api_key;

    const managerGrpcPort = await getFreePort();
    managerHttpPort = await getFreePort();
    const proxyPort = await getFreePort();
    machineId = `test-machine-410-${Date.now()}`;

    startGrpcServer(managerGrpcPort);
    managerApp = await buildManager();
    await managerApp.listen({ port: managerHttpPort, host: '127.0.0.1' });

    machine = {
      server: new MachineServer({
        machineId,
        machineName: 'lifecycle-410 测试机器',
        managerHost: `127.0.0.1:${managerGrpcPort}`,
        grpcPort: await getFreePort(),
        proxyPort,
        maxSessions: 5,
        sessionTimeout: 300000,
        chromePath:
          process.env.CHROME_PATH ||
          (process.platform === 'darwin'
            ? '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome'
            : process.platform === 'linux'
              ? '/usr/bin/google-chrome-stable'
              : 'C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe'),
        heartbeatInterval: 30000,
        // 客户端断开后浏览器保留 60 秒：INT-LIFECYCLE-021 要在这个窗口里重连
        disconnectionTimeout: 60000,
        activityReportInterval: 3000,
        sessionActivityTimeout: 0,
        dataDir: '/tmp/playwright-lifecycle-410-data',
        tempDir: '/tmp/playwright-lifecycle-410-temp',
      }),
      proxyPort,
    };
    await machine.server.start();

    await waitFor('机器上线', async () => {
      const row = await db('machines').where({ id: machineId }).first();
      return row?.status === 'online' ? row : null;
    });
  }, 180000);

  afterAll(async () => {
    if (previousKeepalive === undefined) {
      delete process.env.DISCONNECTION_TIMEOUT;
    } else {
      process.env.DISCONNECTION_TIMEOUT = previousKeepalive;
    }
    if (machine) await machine.server.stop();
    if (managerApp) await managerApp.close();
    if (db) {
      await db('sessions').where({ user_id: testUserId }).del();
      await db('machines').where({ id: machineId }).del();
      await db('users').where({ id: testUserId }).del();
    }
  }, 60000);

  it('INT-LIFECYCLE-019: 释放后的会话经管理端重连 → 410：保活期内是机器端的 session_not_found，过了保活期是管理端的 session_ended', async () => {
    const created = await createSession();
    expect(created.id).toBeTruthy();
    await releaseSession(created.id);

    // 释放 = 结算成 disconnected（end_time 是刚才）：管理端看它还在保活期内，照旧转发，
    // 机器端已经关掉浏览器 → 回 410，管理端原样传给客户端
    const connectUrl = `ws://127.0.0.1:${managerHttpPort}/ws/connect?sessionId=${created.id}&apiKey=${apiKey}`;
    const soonAfterRelease = await attemptWs(connectUrl);
    expect(soonAfterRelease.status).toBe(410);
    expect(soonAfterRelease.headers['x-session-ended']).toBe('session_not_found');
    expect(JSON.parse(soonAfterRelease.body)).toMatchObject({
      error: 'session_not_found',
      sessionId: created.id,
    });

    // 结算时间拨到保活期之前：这次管理端自己就能判定已结束，不再转发
    await db('sessions')
      .where({ id: created.id })
      .update({ end_time: new Date(Date.now() - 20 * 60 * 1000) });
    const pastKeepalive = await attemptWs(connectUrl);
    expect(pastKeepalive.status).toBe(410);
    expect(pastKeepalive.headers['x-session-ended']).toBe('session_ended');
    expect(pastKeepalive.headers['x-session-status']).toBe('disconnected');
    expect(JSON.parse(pastKeepalive.body)).toMatchObject({
      error: 'session_ended',
      status: 'disconnected',
      sessionId: created.id,
    });
    expect(JSON.parse(pastKeepalive.body).message).toBeTruthy();
  }, 60000);

  it('INT-LIFECYCLE-020: 释放后的会话直连机器端代理 → 410，X-Session-Ended: session_not_found', async () => {
    const created = await createSession();
    await releaseSession(created.id);

    // 释放是异步传到机器端的：等它真的不认识这个会话（最多 15 秒），拿最后一次的响应来断言
    let last: WsAttempt = { status: 0, headers: {}, body: '' };
    await waitFor(
      '机器端拒绝重连',
      async () => {
        last = await attemptWs(`ws://127.0.0.1:${machine.proxyPort}/devtools/browser/x?sessionId=${created.id}`);
        return last.status === 410 ? last : null;
      },
      15000
    ).catch(() => undefined);

    expect(last.status).toBe(410);
    expect(last.headers['x-session-ended']).toBe('session_not_found');
    expect(JSON.parse(last.body)).toMatchObject({ error: 'session_not_found', sessionId: created.id });
    expect(JSON.parse(last.body).message).toBe('会话不存在或已结束，请重新创建会话');
  }, 60000);

  it('INT-LIFECYCLE-021: disconnected 不是终态——保活期内用同一个会话重连仍然拿到 101', async () => {
    const created = await createSession();
    const connectUrl = `ws://127.0.0.1:${managerHttpPort}/ws/connect?sessionId=${created.id}&apiKey=${apiKey}`;

    const first = await attemptWs(connectUrl);
    expect(first.status).toBe(101);
    await closeWs(first.ws);

    // 等管理端把会话标成 disconnected（机器端断开后上报）
    const disconnected = await waitFor('会话变成 disconnected', async () => {
      const row = await sessionRow(created.id);
      return row?.status === 'disconnected' ? row : null;
    });
    // 结算写的是 end_time（disconnected_at 一直是空的）
    expect(disconnected.end_time).toBeTruthy();

    // 管理端配了保活期（600 秒），这个会话还在保活期内：必须照旧转发，不能 410
    const second = await attemptWs(connectUrl);
    expect(second.status).toBe(101);
    await closeWs(second.ws);

    await releaseSession(created.id);
    const ended = await attemptWs(connectUrl);
    expect(ended.status).toBe(410);
  }, 90000);
});
