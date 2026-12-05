/**
 * SessionModel.markDisconnected 的 error 结算模式 + 机器离线统一结算（DB 级）
 *
 * 覆盖 issue #69：
 * - 机器离线时活跃会话走带终态守卫的结算（markDisconnected + status: ERROR）
 * - 历史会话不被改写
 * - 点数只按差额扣一次，点数不足扣到 0 不抛错
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { SessionModel } from '../../../models/session/index.js';
import { UserModel } from '../../../models/user.model.js';
import { MachineModel } from '../../../models/machine.model.js';
import { hashPassword } from '../../../utils/auth.js';
import { UserRole, UserStatus, SessionStatus, WebhookEventType } from '../../../shared/types/index.js';
import { clearAllTables } from '../../helpers/database.js';
import { handleMachineOfflineSessions } from '../../../services/machine-offline.service.js';

vi.mock('../../../utils/webhook.js', () => ({
  createWebhookEvent: vi.fn().mockResolvedValue(undefined),
}));

const REASON = '机器离线：连接断开';
// 约 110 秒 => 2 个计费分钟 => 2 点（留余量，避免执行耗时让秒数越过 120 变成 3 点）
const TWO_BILLING_MINUTES_AGO = () => new Date(Date.now() - 110 * 1000);

async function setStartTime(sessionId: string, start: Date): Promise<void> {
  await db('sessions').where({ id: sessionId }).update({ start_time: start });
}

async function rawRow(sessionId: string): Promise<Record<string, unknown>> {
  const row = await db('sessions').where({ id: sessionId }).first();
  return { ...row };
}

describe('markDisconnected - status: ERROR 结算模式', () => {
  let userId: number;
  let machineId: string;

  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();
    vi.clearAllMocks();

    const user = await UserModel.create({
      username: `err_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      password: await hashPassword('password123'),
      role: UserRole.USER,
      status: UserStatus.ACTIVE,
      credits: 100,
    });
    if (!user) {
      throw new Error('Failed to create test user');
    }
    userId = user.id;

    machineId = `machine-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const machine = await MachineModel.register({
      id: machineId,
      hostname: 'test-machine',
      ip: '127.0.0.1',
      grpcPort: 50051,
      proxyPort: 8080,
      maxInstances: 10,
      instanceCount: 3,
    });
    if (!machine) {
      throw new Error('Failed to create test machine');
    }
  });

  async function createSession(port: number): Promise<NonNullable<Awaited<ReturnType<typeof SessionModel.create>>>> {
    const session = await SessionModel.create({ user_id: userId, machine_id: machineId, port });
    if (!session) {
      throw new Error('Failed to create session');
    }
    return session;
  }

  it('最终状态为 error，写入 error_message 和 end_time，不写 disconnected_at', async () => {
    const session = await createSession(30001);
    await SessionModel.markConnected(session.id);
    await setStartTime(session.id, TWO_BILLING_MINUTES_AGO());

    const updated = await SessionModel.markDisconnected(session.id, 0, {
      status: SessionStatus.ERROR,
      error: REASON,
    });

    expect(updated!.status).toBe(SessionStatus.ERROR);
    expect(updated!.error_message).toBe(REASON);
    expect(updated!.end_time).toBeTruthy();
    expect(updated!.duration).toBeGreaterThanOrEqual(110);
    expect(updated!.duration).toBeLessThan(120);
    expect(updated!.credits_used).toBe(2);

    const row = await rawRow(session.id);
    expect(row.status).toBe(SessionStatus.ERROR);
    expect(row.error_message).toBe(REASON);
    expect(row.end_time).toBeTruthy();
    expect(row.disconnected_at).toBeNull();
  });

  it('已终态的会话不再扣费、不被改写', async () => {
    const session = await createSession(30001);
    await setStartTime(session.id, TWO_BILLING_MINUTES_AGO());

    // 第一次结算：100 -> 98
    await SessionModel.markDisconnected(session.id, 0, { status: SessionStatus.ERROR, error: REASON });
    const creditsAfterFirst = (await UserModel.findById(userId))!.credits;
    expect(creditsAfterFirst).toBe(98);
    const snapshot = await rawRow(session.id);

    // 第二次结算：点数不变、行不变
    const again = await SessionModel.markDisconnected(session.id, 0, { status: SessionStatus.ERROR, error: 'x' });
    expect(again!.status).toBe(SessionStatus.ERROR);
    expect((await UserModel.findById(userId))!.credits).toBe(98);
    expect(await rawRow(session.id)).toEqual(snapshot);

    const history = await db('credit_history').where({ user_id: userId });
    expect(history.length).toBe(1);
  });

  it('点数不足时扣到 0，不抛错', async () => {
    const session = await createSession(30001);
    await setStartTime(session.id, TWO_BILLING_MINUTES_AGO());
    await db('users').where({ id: userId }).update({ credits: 1 });

    await expect(
      SessionModel.markDisconnected(session.id, 0, { status: SessionStatus.ERROR, error: REASON })
    ).resolves.not.toThrow();

    expect((await UserModel.findById(userId))!.credits).toBe(0);
    const history = await db('credit_history').where({ user_id: userId });
    expect(history.length).toBe(1);
    expect(history[0].balance_after).toBe(0);
  });

  it('差额只扣一次：已预扣的部分不重复扣', async () => {
    const session = await createSession(30001);
    await setStartTime(session.id, TWO_BILLING_MINUTES_AGO());
    // 模拟监控已预扣 1 点
    await db('sessions').where({ id: session.id }).update({ credits_used: 1 });

    await SessionModel.markDisconnected(session.id, 0, { status: SessionStatus.ERROR, error: REASON });

    // 2 点总量 - 1 点已扣 = 只再扣 1 点
    expect((await UserModel.findById(userId))!.credits).toBe(99);
    const history = await db('credit_history').where({ user_id: userId });
    expect(history.length).toBe(1);
    expect(Number(history[0].amount)).toBe(1);
    expect(String(history[0].description)).toContain('ended with error');
  });

  it('机器实例计数只递减一次', async () => {
    const session = await createSession(30001);

    await SessionModel.markDisconnected(session.id, 0, { status: SessionStatus.ERROR, error: REASON });
    await SessionModel.markDisconnected(session.id, 0, { status: SessionStatus.ERROR, error: REASON });

    expect((await MachineModel.findById(machineId))!.instanceCount).toBe(2);
  });

  it('不传 options 时行为不变：最终状态为 disconnected、不写 error_message', async () => {
    const session = await createSession(30001);
    await setStartTime(session.id, TWO_BILLING_MINUTES_AGO());

    const updated = await SessionModel.markDisconnected(session.id, 0);

    expect(updated!.status).toBe(SessionStatus.DISCONNECTED);
    expect(updated!.error_message).toBeNull();
    expect(updated!.end_time).toBeTruthy();
    expect(updated!.duration).toBeGreaterThanOrEqual(110);
    expect(updated!.duration).toBeLessThan(120);
    expect((await UserModel.findById(userId))!.credits).toBe(98);

    const history = await db('credit_history').where({ user_id: userId });
    expect(history.length).toBe(1);
    expect(String(history[0].description)).toBe(
      `Session usage: ${session.id.substring(0, 8)}... (${updated!.duration}s)`
    );
  });
});

/**
 * 结算时已记录的消耗只增不减（issue #88）
 *
 * 点数监控按会话墙钟把 duration / credits_used 记在会话行上；客户端断开时机器上报的却是
 * "客户端累计附着时长"。以前 markDisconnected 直接用后者覆盖，值被改小，客户端在保活期内
 * 重连后监控按墙钟把差额再扣一遍 —— 同一段时间收两次钱。
 */
describe('markDisconnected - 已记录的消耗只增不减', () => {
  let userId: number;
  let machineId: string;

  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();

    const user = await UserModel.create({
      username: `max_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      password: await hashPassword('password123'),
      role: UserRole.USER,
      status: UserStatus.ACTIVE,
      credits: 100,
    });
    if (!user) {
      throw new Error('Failed to create test user');
    }
    userId = user.id;

    machineId = `machine-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    const machine = await MachineModel.register({
      id: machineId,
      hostname: 'test-machine',
      ip: '127.0.0.1',
      grpcPort: 50051,
      proxyPort: 8080,
      maxInstances: 10,
    });
    if (!machine) {
      throw new Error('Failed to create test machine');
    }
  });

  async function createSession(port: number): Promise<NonNullable<Awaited<ReturnType<typeof SessionModel.create>>>> {
    const session = await SessionModel.create({ user_id: userId, machine_id: machineId, port });
    if (!session) {
      throw new Error('Failed to create session');
    }
    return session;
  }

  /** 模拟点数监控已经按墙钟记过账：会话行记 (duration, credits)，用户余额相应扣减 */
  async function markBilledByMonitor(sessionId: string, duration: number, credits: number): Promise<void> {
    await db('sessions').where({ id: sessionId }).update({ duration, credits_used: credits });
    await db('users').where({ id: userId }).decrement('credits', credits);
  }

  it('上报时长短于已记录时长：保留已记录值，不扣点、不写流水', async () => {
    const session = await createSession(30001);
    await SessionModel.markConnected(session.id);
    await markBilledByMonitor(session.id, 200, 4);

    const updated = await SessionModel.markDisconnected(session.id, 24);

    expect(updated!.status).toBe(SessionStatus.DISCONNECTED);
    expect(updated!.duration).toBe(200);
    expect(updated!.credits_used).toBe(4);
    expect((await UserModel.findById(userId))!.credits).toBe(96);
    expect(await db('credit_history').where({ user_id: userId })).toHaveLength(0);
  });

  it('ERROR 结算同样保留已记录值', async () => {
    const session = await createSession(30002);
    await markBilledByMonitor(session.id, 200, 4);

    const updated = await SessionModel.markDisconnected(session.id, 30, { status: SessionStatus.ERROR, error: REASON });

    expect(updated!.status).toBe(SessionStatus.ERROR);
    expect(updated!.duration).toBe(200);
    expect(updated!.credits_used).toBe(4);
    expect((await UserModel.findById(userId))!.credits).toBe(96);
  });

  it('上报时长长于已记录时长：采用上报值，只补扣差额', async () => {
    const session = await createSession(30001);
    await markBilledByMonitor(session.id, 200, 4);

    const updated = await SessionModel.markDisconnected(session.id, 260);

    expect(updated!.duration).toBe(260);
    expect(updated!.credits_used).toBe(5);
    expect((await UserModel.findById(userId))!.credits).toBe(95);
    const history = await db('credit_history').where({ user_id: userId });
    expect(history).toHaveLength(1);
    expect(Number(history[0].amount)).toBe(1);
  });

  it('断开 → 重连 → 再断开：两次结算加起来只收墙钟对应的点数', async () => {
    const session = await createSession(30001);
    await SessionModel.markConnected(session.id);
    await markBilledByMonitor(session.id, 245, 5);

    // 第一次断开：机器上报 24 秒
    await SessionModel.markDisconnected(session.id, 24);
    // 保活期内重连，状态回到 connected；第二次断开：机器上报 26 秒
    await SessionModel.markConnected(session.id);
    const updated = await SessionModel.markDisconnected(session.id, 26);

    expect(updated!.status).toBe(SessionStatus.DISCONNECTED);
    expect(updated!.credits_used).toBe(5);
    expect((await UserModel.findById(userId))!.credits).toBe(95);
    expect(await db('credit_history').where({ user_id: userId })).toHaveLength(0);
  });

  it('会话行没有已记录时长时，行为与以前一致（采用上报值）', async () => {
    const session = await createSession(30001);

    const updated = await SessionModel.markDisconnected(session.id, 130);

    expect(updated!.duration).toBe(130);
    expect(updated!.credits_used).toBe(3);
    expect((await UserModel.findById(userId))!.credits).toBe(97);
  });
});

describe('handleMachineOfflineSessions（DB 级）', () => {
  let userId: number;
  let machineId: string;

  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();
    vi.clearAllMocks();

    const user = await UserModel.create({
      username: `off_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      password: await hashPassword('password123'),
      role: UserRole.USER,
      status: UserStatus.ACTIVE,
      credits: 100,
    });
    if (!user) {
      throw new Error('Failed to create test user');
    }
    userId = user.id;

    machineId = `machine-${Date.now()}-${Math.random().toString(36).slice(2)}`;
    await MachineModel.register({ id: machineId, hostname: 'test-machine', ip: '127.0.0.1' });
    await MachineModel.register({ id: 'other-machine', hostname: 'other-machine', ip: '127.0.0.2' });
  });

  it('只结算 created / connected 会话，历史会话一字未改，点数按差额只扣一次', async () => {
    const created = (await SessionModel.create({ user_id: userId, machine_id: machineId, port: 30001 }))!;
    const connected = (await SessionModel.create({ user_id: userId, machine_id: machineId, port: 30002 }))!;
    await SessionModel.markConnected(connected.id);
    const historical = (await SessionModel.create({ user_id: userId, machine_id: machineId, port: 30003 }))!;
    await SessionModel.markError(historical.id, 60); // 100 -> 99
    const otherMachine = (await SessionModel.create({ user_id: userId, machine_id: 'other-machine', port: 30004 }))!;

    await setStartTime(created.id, TWO_BILLING_MINUTES_AGO());
    await setStartTime(connected.id, TWO_BILLING_MINUTES_AGO());

    const historyBefore = await rawRow(historical.id);
    const otherBefore = await rawRow(otherMachine.id);
    const creditsBefore = (await UserModel.findById(userId))!.credits;
    expect(creditsBefore).toBe(99);

    const count = await handleMachineOfflineSessions(machineId, REASON, { force: true });

    expect(count).toBe(2);
    for (const id of [created.id, connected.id]) {
      const row = await rawRow(id);
      expect(row.status).toBe(SessionStatus.ERROR);
      expect(row.error_message).toBe(REASON);
      expect(row.end_time).toBeTruthy();
    }
    expect(await rawRow(historical.id)).toEqual(historyBefore);
    expect(await rawRow(otherMachine.id)).toEqual(otherBefore);

    // 两条会话各扣 2 点；本次之前 credit_history 为空（markError 的预扣不写流水），
    // 所以这里应恰好是两条新流水
    expect((await UserModel.findById(userId))!.credits).toBe(99 - 4);
    const history = await db('credit_history').where({ user_id: userId }).orderBy('id', 'asc');
    expect(history.length).toBe(2);
    // 一条流水对应一条会话（metadata 以 JSON 字符串落库）
    expect(history.map((h) => String(h.metadata))).toEqual([
      expect.stringContaining(created.id),
      expect.stringContaining(connected.id),
    ]);

    // 再次触发（幂等）：没有新的结算、没有新的扣点
    vi.mocked((await import('../../../utils/webhook.js')).createWebhookEvent).mockClear();
    expect(await handleMachineOfflineSessions(machineId, REASON, { force: true })).toBe(0);
    expect((await UserModel.findById(userId))!.credits).toBe(99 - 4);
    expect((await db('credit_history').where({ user_id: userId })).length).toBe(2);
    expect(vi.mocked((await import('../../../utils/webhook.js')).createWebhookEvent)).not.toHaveBeenCalled();
  });

  it('webhook 每个会话恰好一次，payload 带原因和时长', async () => {
    const first = (await SessionModel.create({ user_id: userId, machine_id: machineId, port: 30001 }))!;
    const second = (await SessionModel.create({ user_id: userId, machine_id: machineId, port: 30002 }))!;
    await setStartTime(first.id, TWO_BILLING_MINUTES_AGO());
    await setStartTime(second.id, TWO_BILLING_MINUTES_AGO());

    await handleMachineOfflineSessions(machineId, REASON, { force: true });

    const { createWebhookEvent } = await import('../../../utils/webhook.js');
    expect(
      vi
        .mocked(createWebhookEvent)
        .mock.calls.map((c) => c[2].session_id)
        .sort()
    ).toEqual([first.id, second.id].sort());
    for (const call of vi.mocked(createWebhookEvent).mock.calls) {
      expect(call[0]).toBe(userId);
      expect(call[1]).toBe(WebhookEventType.SESSION_ERROR);
      expect(call[2].error).toBe(REASON);
      expect(call[2].duration).toBeGreaterThanOrEqual(110);
      expect(call[2].duration).toBeLessThan(120);
      expect(call[2].error_at).toBeInstanceOf(Date);
    }
  });
});
