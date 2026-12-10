/**
 * SessionModel.markDisconnected 的墙钟兜底（时长三档取最大）（DB 级）
 *
 * 背景：客户端断开时机器上报的 duration 是「客户端累计附着时长」，点数监控又按轮询间隔
 * 把 duration / credits_used 记在会话行上，两者都可能落后于真实经过的时间
 * （实测一个实际跑了 35 秒的本地会话，两个值都只记到 12 秒）。
 * 以前 markDisconnected 只在「机器上报值 vs 已记录值」里取最大，漏了墙钟这一档，
 * 落库的 duration / credits_used 会偏小（少扣点）。
 *
 * 修复后：finalDuration = max(机器上报值, 已记录值, 墙钟 now − start_time)，
 * 三个来源任何一个更大都不回退。
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { SessionModel } from '../../../models/session/index.js';
import { UserModel } from '../../../models/user.model.js';
import { MachineModel } from '../../../models/machine.model.js';
import { hashPassword } from '../../../utils/auth.js';
import { UserRole, UserStatus, SessionStatus } from '../../../shared/types/index.js';
import { clearAllTables } from '../../helpers/database.js';
import { calculateCreditsUsed } from '../../../shared/utils/credits-calculator.js';

vi.mock('../../../utils/webhook.js', () => ({
  createWebhookEvent: vi.fn().mockResolvedValue(undefined),
}));

async function setStartTime(sessionId: string, start: Date): Promise<void> {
  await db('sessions').where({ id: sessionId }).update({ start_time: start });
}

describe('markDisconnected - 墙钟兜底（三档取最大）', () => {
  let userId: number;
  let machineId: string;

  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();

    const user = await UserModel.create({
      username: `wall_${Date.now()}_${Math.random().toString(36).slice(2)}`,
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

  /** 模拟点数监控已按「客户端累计附着时长」记过账：会话行记 (duration, credits)，用户余额相应扣减 */
  async function markBilledByMonitor(sessionId: string, duration: number, credits: number): Promise<void> {
    await db('sessions').where({ id: sessionId }).update({ duration, credits_used: credits });
    await db('users').where({ id: userId }).decrement('credits', credits);
  }

  it('上报 12 秒、已记录 12 秒、实际跑了 35 秒：按墙钟落库，不再少算', async () => {
    const session = await createSession(30001);
    await SessionModel.markConnected(session.id);
    await markBilledByMonitor(session.id, 12, 1);
    await setStartTime(session.id, new Date(Date.now() - 35 * 1000));

    const updated = await SessionModel.markDisconnected(session.id, 12);

    // 墙钟（≥35 秒）顶上机器上报值和已记录值
    expect(updated!.status).toBe(SessionStatus.DISCONNECTED);
    expect(updated!.duration).toBeGreaterThanOrEqual(35);
    expect(updated!.credits_used).toBe(calculateCreditsUsed(updated!.duration!));
    // 12 秒和 35 秒同属一个计费分钟：credits_used 不变、不产生新扣费
    expect(updated!.credits_used).toBe(1);
    expect((await UserModel.findById(userId))!.credits).toBe(99);
    expect(await db('credit_history').where({ user_id: userId })).toHaveLength(0);
  });

  it('墙钟跨过计费分钟：点数跟着墙钟补差额', async () => {
    const session = await createSession(30001);
    await SessionModel.markConnected(session.id);
    await markBilledByMonitor(session.id, 12, 1);
    await setStartTime(session.id, new Date(Date.now() - 65 * 1000));

    const updated = await SessionModel.markDisconnected(session.id, 12);

    expect(updated!.duration).toBeGreaterThanOrEqual(65);
    expect(updated!.duration).toBeLessThan(75);
    // 65 秒 = 2 个计费分钟：已扣 1 点，只补扣差额 1 点
    expect(updated!.credits_used).toBe(2);
    expect((await UserModel.findById(userId))!.credits).toBe(98);
    const history = await db('credit_history').where({ user_id: userId });
    expect(history).toHaveLength(1);
    expect(Number(history[0].amount)).toBe(1);
  });

  it('机器上报值本来就比墙钟大（上报含历史段 / 时钟偏移）：仍取上报值，不回退', async () => {
    const session = await createSession(30001);
    await SessionModel.markConnected(session.id);
    await setStartTime(session.id, new Date(Date.now() - 10 * 1000));

    const updated = await SessionModel.markDisconnected(session.id, 300);

    expect(updated!.duration).toBe(300);
    expect(updated!.credits_used).toBe(5);
    expect((await UserModel.findById(userId))!.credits).toBe(95);
  });

  it('已记录值比墙钟和上报值都大：保留已记录值（原有行为不回退）', async () => {
    const session = await createSession(30001);
    await SessionModel.markConnected(session.id);
    await markBilledByMonitor(session.id, 200, 4);
    await setStartTime(session.id, new Date(Date.now() - 30 * 1000));

    const updated = await SessionModel.markDisconnected(session.id, 24);

    expect(updated!.status).toBe(SessionStatus.DISCONNECTED);
    expect(updated!.duration).toBe(200);
    expect(updated!.credits_used).toBe(4);
    expect((await UserModel.findById(userId))!.credits).toBe(96);
    expect(await db('credit_history').where({ user_id: userId })).toHaveLength(0);
  });
});
