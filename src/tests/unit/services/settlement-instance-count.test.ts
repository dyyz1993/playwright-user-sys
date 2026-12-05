/**
 * 结算与机器实例计数（真实 SQLite）
 * 覆盖：
 * - case 'closed'：created 会话按过期结算；connected 会话按断开结算；都不重复递减 instance_count
 * - credits-monitor / admin-session：markDisconnected 之后不再重复递减 instance_count
 * SessionModel / MachineModel / UserModel 走真实数据库，机器连接与 webhook mock
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { SessionModel } from '../../../models/session/index.js';
import { UserModel } from '../../../models/user.model.js';
import { MachineModel } from '../../../models/machine.model.js';
import { hashPassword } from '../../../utils/auth.js';
import { UserRole, UserStatus, SessionStatus, WebhookEventType } from '../../../shared/types/index.js';
import { clearAllTables } from '../../helpers/database.js';

const mockCloseBrowser = vi.fn().mockResolvedValue(true);
const mockGetActiveConnections = vi.fn<() => string[]>(() => []);
const mockSendCloseBrowserCommand = vi.fn();
const mockCreateWebhookEvent = vi.fn().mockResolvedValue(undefined);

vi.mock('../../../services/machine-grpc/index.js', () => ({
  connectionManager: {
    closeBrowser: mockCloseBrowser,
    getActiveConnections: mockGetActiveConnections,
    sendCloseBrowserCommand: mockSendCloseBrowserCommand,
    isConnected: vi.fn(() => true),
  },
}));

vi.mock('../../../utils/webhook.js', () => ({
  createWebhookEvent: mockCreateWebhookEvent,
}));

vi.mock('../../../services/memory-store.service.js', () => ({
  memoryStore: { updateMachineStatus: vi.fn(), getMachine: vi.fn() },
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const MACHINE_ID = 'machine-settle';

describe('结算与机器实例计数（真实 SQLite）', () => {
  let userId: number;
  let sendCloseBrowserCommand: ReturnType<typeof vi.fn>;

  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    mockCloseBrowser.mockResolvedValue(true);
    mockGetActiveConnections.mockReturnValue([MACHINE_ID]);
    mockCreateWebhookEvent.mockResolvedValue(undefined);
    await clearAllTables();

    const user = await UserModel.create({
      username: `settle_user_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      password: await hashPassword('password123'),
      role: UserRole.USER,
      status: UserStatus.ACTIVE,
      credits: 0,
    });
    if (!user) throw new Error('Failed to create test user');
    userId = user.id;

    await MachineModel.register({
      id: MACHINE_ID,
      hostname: 'settle-machine',
      ip: '127.0.0.1',
      grpcPort: 50052,
      proxyPort: 8082,
      maxInstances: 10,
    });
  });

  async function setInstanceCount(count: number): Promise<void> {
    await db('machines').where({ id: MACHINE_ID }).update({ instance_count: count });
  }

  async function getInstanceCount(): Promise<number> {
    const machine = await db('machines').where({ id: MACHINE_ID }).first();
    return machine.instance_count;
  }

  async function createSession(status: SessionStatus, extra: { credits_used?: number; duration?: number } = {}) {
    const session = await SessionModel.create({ user_id: userId, machine_id: MACHINE_ID });
    if (!session) throw new Error('Failed to create session');
    if (status === SessionStatus.CONNECTED) {
      await SessionModel.markConnected(session.id);
    }
    if (extra.credits_used !== undefined || extra.duration !== undefined) {
      await db('sessions')
        .where({ id: session.id })
        .update({
          ...(extra.credits_used !== undefined ? { credits_used: extra.credits_used } : {}),
          ...(extra.duration !== undefined ? { duration: extra.duration } : {}),
        });
    }
    return session;
  }

  function webhookTypes(): string[] {
    return mockCreateWebhookEvent.mock.calls.map((c) => c[1] as string);
  }

  async function makeHandler() {
    sendCloseBrowserCommand = vi.fn();
    const mod = await import('../../../services/machine-grpc/connection-message-handler.js');
    const handler = new mod.ConnectionMessageHandler(
      sendCloseBrowserCommand as unknown as ConstructorParameters<typeof mod.ConnectionMessageHandler>[0]
    );
    return (sessionId: string, status: string, duration: number) =>
      handler.handle(MACHINE_ID, { session_status: { session_id: sessionId, status, duration } });
  }

  it('SC-01: connected 会话收到 closed → disconnected，instance_count 只减 1', async () => {
    const session = await createSession(SessionStatus.CONNECTED);
    await setInstanceCount(2);
    const handle = await makeHandler();

    await handle(session.id, 'closed', 60);

    expect((await SessionModel.findById(session.id))?.status).toBe(SessionStatus.DISCONNECTED);
    expect(await getInstanceCount()).toBe(1);
    expect(webhookTypes()).toEqual([WebhookEventType.SESSION_DISCONNECTED]);
  });

  it('SC-02: created（从未接入）会话收到 closed → expired，只发 SESSION_EXPIRED，不通知机器关浏览器', async () => {
    const session = await createSession(SessionStatus.CREATED);
    await setInstanceCount(2);
    mockCloseBrowser.mockClear();
    const handle = await makeHandler();

    await handle(session.id, 'closed', 60);

    const settled = await SessionModel.findById(session.id);
    expect(settled?.status).toBe(SessionStatus.EXPIRED);
    expect(await getInstanceCount()).toBe(1);
    expect(webhookTypes()).toEqual([WebhookEventType.SESSION_EXPIRED]);
    expect(mockCreateWebhookEvent).toHaveBeenCalledWith(
      userId,
      WebhookEventType.SESSION_EXPIRED,
      expect.objectContaining({ session_id: session.id, duration: 60 })
    );
    expect(mockCloseBrowser).not.toHaveBeenCalled();
  });

  it('SC-03: 点数监控因点数不足关闭会话后，instance_count 只减 1', async () => {
    // 已记录的点数覆盖当前时长 → 本轮不产生新扣点（用户 0 点，扣点事务不会失败），直接进入「点数不足关闭」分支
    await createSession(SessionStatus.CONNECTED, { credits_used: 10, duration: 600 });
    await setInstanceCount(2);

    const { checkSessionCredits } = await import('../../../services/credits-monitor.service.js');
    await checkSessionCredits();

    expect(await getInstanceCount()).toBe(1);
  });

  it('SC-04: 管理员批量结束会话后，instance_count 只减 1', async () => {
    const session = await createSession(SessionStatus.CONNECTED);
    await setInstanceCount(2);

    const { batchReleaseSessions } = await import('../../../services/admin-session.service.js');
    const result = await batchReleaseSessions([session.id]);

    expect(result.released).toEqual([session.id]);
    expect(result.failed).toEqual([]);
    expect((await SessionModel.findById(session.id))?.status).toBe(SessionStatus.DISCONNECTED);
    expect(await getInstanceCount()).toBe(1);
  });
});
