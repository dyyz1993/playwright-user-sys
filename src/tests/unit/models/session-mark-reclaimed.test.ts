/**
 * SessionModel.markReclaimedAfterDisconnect 单元测试
 * 场景（端到端实测 2026-12-06）：机器端回收会话时关浏览器，客户端连接先断，管理端先按「客户端断开」结算成
 * disconnected；随后机器端带原因的 closed 才到。这个方法只把结果改成 expired + 原因，计费 / 时长 / 实例计数不动。
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { SessionModel } from '../../../models/session/index.js';
import { UserModel } from '../../../models/user.model.js';
import { MachineModel } from '../../../models/machine.model.js';
import { CreditHistoryModel } from '../../../models/credit-history.model.js';
import { hashPassword } from '../../../utils/auth.js';
import { UserRole, UserStatus, SessionStatus } from '../../../shared/types/index.js';
import { clearAllTables } from '../../helpers/database.js';

vi.mock('../../../utils/webhook.js', () => ({
  createWebhookEvent: vi.fn().mockResolvedValue(undefined),
}));

describe('SessionModel.markReclaimedAfterDisconnect', () => {
  let testUser: { id: number; credits: number };
  let testMachine: { id: string };

  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();

    const user = await UserModel.create({
      username: `reclaimed_user_${Date.now()}_${Math.random().toString(36).slice(2)}`,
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

  async function createSession(status: SessionStatus) {
    const session = await SessionModel.create({ user_id: testUser.id, machine_id: testMachine.id });
    if (!session) throw new Error('Failed to create session');
    await db('sessions').where({ id: session.id }).update({ status });
    return session;
  }

  /** 把会话写成「已按客户端断开结算过」的样子，并让用户和机器的计数与之一致 */
  async function settleAsDisconnected(sessionId: string) {
    await db('sessions')
      .where({ id: sessionId })
      .update({ status: SessionStatus.DISCONNECTED, duration: 40, credits_used: 1, end_time: new Date() });
    await db('users').where({ id: testUser.id }).update({ credits: 99 });
    await db('machines').where({ id: testMachine.id }).update({ instance_count: 0 });
  }

  async function reloadSession(id: string) {
    return db('sessions').where({ id }).first();
  }

  it('MR-01: disconnected + 原因 → 改成 expired 并写 error_message；时长、点数、实例计数、流水都不动', async () => {
    const session = await createSession(SessionStatus.DISCONNECTED);
    await settleAsDisconnected(session.id);
    const historyBefore = await CreditHistoryModel.findByUserId(testUser.id, 100);

    const updated = await SessionModel.markReclaimedAfterDisconnect(session.id, 'idle_timeout');

    expect(updated?.status).toBe(SessionStatus.EXPIRED);
    const row = await reloadSession(session.id);
    expect(row.status).toBe(SessionStatus.EXPIRED);
    expect(row.error_message).toBe('idle_timeout');
    // 断开结算已经做过：这里不能再动
    expect(row.duration).toBe(40);
    expect(row.credits_used).toBe(1);
    expect((await db('users').where({ id: testUser.id }).first()).credits).toBe(99);
    expect((await db('machines').where({ id: testMachine.id }).first()).instance_count).toBe(0);
    expect(await CreditHistoryModel.findByUserId(testUser.id, 100)).toHaveLength(historyBefore.length);
  });

  it('MR-02: 已是 expired（另一条路径先结算过）→ 不改，返回 null', async () => {
    const session = await createSession(SessionStatus.EXPIRED);

    expect(await SessionModel.markReclaimedAfterDisconnect(session.id, 'resource_pressure')).toBeNull();
    const row = await reloadSession(session.id);
    expect(row.status).toBe(SessionStatus.EXPIRED);
    expect(row.error_message).toBeNull();
  });

  it('MR-03: 还没结算的 connected 会话 → 不动（这个方法不能拿来结算），返回 null', async () => {
    const session = await createSession(SessionStatus.CONNECTED);

    expect(await SessionModel.markReclaimedAfterDisconnect(session.id, 'idle_timeout')).toBeNull();
    expect((await reloadSession(session.id)).status).toBe(SessionStatus.CONNECTED);
  });

  it('MR-04: 会话不存在时返回 null', async () => {
    expect(await SessionModel.markReclaimedAfterDisconnect('nonexistent-id', 'idle_timeout')).toBeNull();
  });
});
