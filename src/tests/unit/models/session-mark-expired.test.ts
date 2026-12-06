/**
 * SessionModel.markExpired 单元测试
 * 覆盖：终态守卫（幂等）、差额扣点、点数不足扣到 0、写 credit_history、递减机器 instance_count
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { SessionModel } from '../../../models/session/index.js';
import { UserModel } from '../../../models/user.model.js';
import { MachineModel } from '../../../models/machine.model.js';
import { hashPassword } from '../../../utils/auth.js';
import { UserRole, UserStatus, SessionStatus } from '../../../shared/types/index.js';
import { clearAllTables } from '../../helpers/database.js';

vi.mock('../../../utils/webhook.js', () => ({
  createWebhookEvent: vi.fn().mockResolvedValue(undefined),
}));

// ME-16 用真实的 settleExpiredSession：机器连接换成假件（那个用例不通知机器）
vi.mock('../../../services/machine-grpc/index.js', () => ({
  connectionManager: { isConnected: vi.fn().mockReturnValue(false), closeBrowser: vi.fn() },
}));

describe('SessionModel.markExpired', () => {
  let testUser: { id: number; credits: number };
  let testMachine: { id: string };

  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();

    const user = await UserModel.create({
      username: `expired_user_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      password: await hashPassword('password123'),
      role: UserRole.USER,
      status: UserStatus.ACTIVE,
      credits: 100,
    });
    if (!user) throw new Error('Failed to create test user');
    testUser = user;

    const machine = await MachineModel.register({
      id: `machine-${Date.now()}-${Math.random().toString(36).slice(2)}`,
      hostname: 'test-machine',
      ip: '127.0.0.1',
      grpcPort: 50051,
      proxyPort: 8080,
      maxInstances: 10,
    });
    if (!machine) throw new Error('Failed to create test machine');
    testMachine = machine;
  });

  async function createSession(extra: { start_time?: Date; machine_id?: string | null; credits_used?: number } = {}) {
    const session = await SessionModel.create({
      user_id: testUser.id,
      machine_id: extra.machine_id === undefined ? testMachine.id : extra.machine_id,
    });
    if (!session) throw new Error('Failed to create session');
    if (extra.start_time || extra.credits_used) {
      await db('sessions')
        .where({ id: session.id })
        .update({
          ...(extra.start_time ? { start_time: extra.start_time } : {}),
          ...(extra.credits_used !== undefined ? { credits_used: extra.credits_used } : {}),
        });
    }
    return session;
  }

  async function reloadSession(id: string) {
    return db('sessions').where({ id }).first();
  }

  async function getUserCredits(): Promise<number> {
    const user = await db('users').where({ id: testUser.id }).first();
    return user.credits;
  }

  it('ME-01: created 会话被标记为 expired，写入 end_time / duration / credits_used', async () => {
    const session = await createSession();

    const updated = await SessionModel.markExpired(session.id, 600);

    expect(updated?.status).toBe(SessionStatus.EXPIRED);
    expect(updated?.duration).toBe(600);
    expect(updated?.end_time).toBeTruthy();
    expect(updated?.credits_used).toBeGreaterThan(0);
    const row = await reloadSession(session.id);
    expect(row.status).toBe('expired');
    expect(row.end_time).not.toBeNull();
  });

  it('ME-02: 按差额扣点：已预扣的部分不重复扣', async () => {
    // 10 分钟 → creditsUsed = 10；监控已预扣 4 点，只应再扣 6 点
    const session = await createSession({ credits_used: 4 });

    await SessionModel.markExpired(session.id, 600);

    expect(await getUserCredits()).toBe(94);
    const history = await db('credit_history').where({ user_id: testUser.id });
    expect(history).toHaveLength(1);
    expect(history[0].amount).toBe(6);
    expect(history[0].action).toBe('use');
    expect(history[0].balance_after).toBe(94);
    expect(history[0].description).toContain(session.id.substring(0, 8));
  });

  it('ME-03: credits_used 未增加时不扣点、不写 credit_history', async () => {
    const session = await createSession({ credits_used: 50 });

    await SessionModel.markExpired(session.id, 600);

    expect(await getUserCredits()).toBe(100);
    expect(await db('credit_history').where({ user_id: testUser.id })).toHaveLength(0);
  });

  it('ME-04: 点数不足时扣到 0，不抛错，会话仍进入 expired', async () => {
    await db('users').where({ id: testUser.id }).update({ credits: 3 });
    const session = await createSession();

    await expect(SessionModel.markExpired(session.id, 1800)).resolves.toBeTruthy();

    const row = await reloadSession(session.id);
    expect(row.status).toBe('expired');
    expect(await getUserCredits()).toBe(0);
    const history = await db('credit_history').where({ user_id: testUser.id });
    expect(history).toHaveLength(1);
    expect(history[0].balance_after).toBe(0);
  });

  it('ME-05: 递减机器 instance_count（下限 0）', async () => {
    const session = await createSession();
    await db('machines').where({ id: testMachine.id }).update({ instance_count: 2 });

    await SessionModel.markExpired(session.id, 600);

    const machine = await db('machines').where({ id: testMachine.id }).first();
    expect(machine.instance_count).toBe(1);

    // 再次过期同一个会话（已是终态）不应再递减
    await SessionModel.markExpired(session.id, 600);
    const after = await db('machines').where({ id: testMachine.id }).first();
    expect(after.instance_count).toBe(1);
  });

  it('ME-06: instance_count 已为 0 时不会被减成负数', async () => {
    const session = await createSession();
    await db('machines').where({ id: testMachine.id }).update({ instance_count: 0 });

    await SessionModel.markExpired(session.id, 600);

    const machine = await db('machines').where({ id: testMachine.id }).first();
    expect(machine.instance_count).toBe(0);
  });

  it('ME-07: 会话没有机器时不操作 machines 表', async () => {
    const session = await createSession({ machine_id: null });

    const updated = await SessionModel.markExpired(session.id, 600);

    expect(updated?.status).toBe(SessionStatus.EXPIRED);
    const machine = await db('machines').where({ id: testMachine.id }).first();
    expect(machine.instance_count).toBe(0);
  });

  it('ME-08: 终态守卫：已是 expired 的会话重复调用幂等（不扣费、不写流水、不递减），并返回 null', async () => {
    const session = await createSession();
    await SessionModel.markExpired(session.id, 600);
    const creditsAfterFirst = await getUserCredits();

    const second = await SessionModel.markExpired(session.id, 600);
    const third = await SessionModel.markExpired(session.id, 900);

    // 没有真的结算就不返回会话：否则调用方会把上一次的结果当成「这次结算的」
    expect(second).toBeNull();
    expect(third).toBeNull();
    const row = await reloadSession(session.id);
    expect(row.status).toBe(SessionStatus.EXPIRED);
    expect(row.duration).toBe(600);
    expect(await getUserCredits()).toBe(creditsAfterFirst);
    expect(await db('credit_history').where({ user_id: testUser.id })).toHaveLength(1);
  });

  it('ME-16: 同一个会话被两条路径重复上报时只结算一次、事件只发一次（提前回收的流消息 + RPC 响应）', async () => {
    // 真实的 settleExpiredSession + 真实的 markExpired
    const { createWebhookEvent } = await import('../../../utils/webhook.js');
    vi.mocked(createWebhookEvent).mockClear();
    const { settleExpiredSession } = await import('../../../services/session-timeout.service.js');
    const session = await createSession();
    const target = { id: session.id, user_id: testUser.id, machine_id: testMachine.id };

    const first = await settleExpiredSession(target, {
      duration: 600,
      notifyMachine: false,
      reason: 'resource_pressure',
    });
    // 机器端的流消息和回收 RPC 的响应各上报一次，谁先到不确定
    const second = await settleExpiredSession(target, {
      duration: 600,
      notifyMachine: false,
      reason: 'resource_pressure',
    });

    expect(first).toBe(true);
    expect(second).toBe(false);
    expect(createWebhookEvent).toHaveBeenCalledTimes(1);
    expect(await db('credit_history').where({ user_id: testUser.id })).toHaveLength(1);
    expect((await reloadSession(session.id)).status).toBe(SessionStatus.EXPIRED);
  });

  // 注：当前表结构 status 枚举只有 created/connected/disconnected/expired/error，completed 落不了库，这里只测能落库的终态
  it.each([
    ['disconnected', SessionStatus.DISCONNECTED],
    ['error', SessionStatus.ERROR],
  ])('ME-09: 已是终态 %s 的会话不被改成 expired，也不扣费', async (status) => {
    const session = await createSession();
    await db('sessions').where({ id: session.id }).update({ status, end_time: new Date() });

    const result = await SessionModel.markExpired(session.id, 600);

    // 别的终态同样不算这次结算的
    expect(result).toBeNull();
    const row = await reloadSession(session.id);
    expect(row.status).toBe(status);
    expect(row.end_time).toBeTruthy();
    expect(await getUserCredits()).toBe(100);
    expect(await db('credit_history').where({ user_id: testUser.id })).toHaveLength(0);
    const machine = await db('machines').where({ id: testMachine.id }).first();
    expect(machine.instance_count).toBe(0);
  });

  it('ME-10: duration 传 0 时按 start_time 推算持续时间', async () => {
    const session = await createSession({ start_time: new Date(Date.now() - 5 * 60 * 1000) });

    const updated = await SessionModel.markExpired(session.id, 0);

    expect(updated?.status).toBe(SessionStatus.EXPIRED);
    expect(updated?.duration).toBeGreaterThanOrEqual(290);
    expect(updated?.duration).toBeLessThanOrEqual(310);
  });

  it('ME-11: 会话不存在时返回 null', async () => {
    expect(await SessionModel.markExpired('nonexistent-id', 600)).toBeNull();
    expect(await getUserCredits()).toBe(100);
  });

  it('ME-13: 传 reason 时写入 error_message（给用户 / 管理员看为什么过期）', async () => {
    const session = await createSession();

    await SessionModel.markExpired(session.id, 600, 'resource_pressure');

    const row = await reloadSession(session.id);
    expect(row.status).toBe('expired');
    expect(row.error_message).toBe('resource_pressure');
  });

  it('ME-14: 不传 reason 时不动 error_message（行为与之前一致）', async () => {
    const session = await createSession();
    await db('sessions').where({ id: session.id }).update({ error_message: '之前写下的原因' });

    await SessionModel.markExpired(session.id, 600);

    const row = await reloadSession(session.id);
    expect(row.status).toBe('expired');
    expect(row.error_message).toBe('之前写下的原因');
  });

  it('ME-15: 已是终态的会话即使带 reason 也不改 error_message', async () => {
    const session = await createSession();
    await SessionModel.markExpired(session.id, 600);

    await SessionModel.markExpired(session.id, 900, 'resource_pressure');

    const row = await reloadSession(session.id);
    expect(row.error_message).toBeNull();
    expect(row.duration).toBe(600);
  });

  it('ME-12: 负数持续时间重置为 0', async () => {
    const session = await createSession();

    const updated = await SessionModel.markExpired(session.id, -5);

    expect(updated?.status).toBe(SessionStatus.EXPIRED);
    expect(updated?.duration).toBe(0);
  });
});
