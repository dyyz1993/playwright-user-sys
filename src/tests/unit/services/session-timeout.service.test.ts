/**
 * SessionTimeoutService 单元测试
 * 覆盖：创建后从未接入的会话过期结算（expireUnconnectedSessions）、心跳对账（reconcileMachineSessions）
 *
 * 会话查询走真实 SQLite（验证 created_at 时间比较），结算 / webhook / 机器连接全部 mock
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { SessionStatus, WebhookEventType } from '../../../shared/types/index.js';
import { UserModel } from '../../../models/user.model.js';
import { MachineModel } from '../../../models/machine.model.js';
import { hashPassword } from '../../../utils/auth.js';
import { clearAllTables } from '../../helpers/database.js';
import { UserRole, UserStatus } from '../../../shared/types/index.js';

const mockMarkExpired = vi.fn();
const mockMarkDisconnected = vi.fn();
const mockIsConnected = vi.fn<boolean, [string], boolean>(() => false);
const mockCloseBrowser = vi.fn().mockResolvedValue(undefined);
const mockCreateWebhookEvent = vi.fn().mockResolvedValue(undefined);

vi.mock('../../../models/session/index.js', () => ({
  SessionModel: {
    markExpired: mockMarkExpired,
    markDisconnected: mockMarkDisconnected,
  },
}));

vi.mock('../../../services/machine-grpc/index.js', () => ({
  connectionManager: {
    isConnected: mockIsConnected,
    closeBrowser: mockCloseBrowser,
  },
}));

vi.mock('../../../utils/webhook.js', () => ({
  createWebhookEvent: mockCreateWebhookEvent,
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

/** 外键要求 user_id / machine_id 真实存在：用户按名字在建表后查得的 ID 映射，机器用固定 ID */
const userIds: Record<string, number> = {};

/** 直接插入一条会话，created_at 可控 */
async function insertSession(row: {
  id: string;
  status: SessionStatus;
  createdAt: Date;
  machine_id?: string | null;
  user?: string;
  updatedAt?: Date;
}): Promise<string> {
  const id = row.id;
  const now = new Date();
  await db('sessions').insert({
    id,
    user_id: userIds[row.user ?? 'u1'],
    machine_id: row.machine_id ?? null,
    port: 0,
    status: row.status,
    options: '{}',
    duration: 0,
    credits_used: 0,
    start_time: now,
    created_at: row.createdAt,
    updated_at: row.updatedAt ?? now,
  });
  return id;
}

describe('SessionTimeoutService', () => {
  let expireUnconnectedSessions: typeof import('../../../services/session-timeout.service.js').expireUnconnectedSessions;
  let reconcileMachineSessions: typeof import('../../../services/session-timeout.service.js').reconcileMachineSessions;
  let startSessionTimeoutMonitor: typeof import('../../../services/session-timeout.service.js').startSessionTimeoutMonitor;

  /** 外键：会话行的 user_id / machine_id 必须真实存在，这里固定造 4 个用户、7 台机器 */
  beforeAll(async () => {
    await initDatabase();
    await clearAllTables();

    const password = await hashPassword('password123');
    for (const name of ['u1', 'u7', 'u8', 'u42']) {
      const user = await UserModel.create({
        username: `st_${name}`,
        password,
        role: UserRole.USER,
        status: UserStatus.ACTIVE,
        credits: 100,
      });
      if (!user) throw new Error(`Failed to create user ${name}`);
      userIds[name] = user.id;
    }

    for (const id of [
      'machine-1',
      'machine-2',
      'machine-3',
      'machine-x',
      'machine-online',
      'machine-offline',
      'machine-ghost',
    ]) {
      await MachineModel.register({
        id,
        hostname: id,
        ip: '127.0.0.1',
        grpcPort: 50051,
        proxyPort: 8080,
        maxInstances: 10,
      });
    }
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    mockIsConnected.mockReturnValue(false);
    mockCloseBrowser.mockResolvedValue(undefined);
    mockMarkExpired.mockImplementation(async (id: string) => ({ id, status: SessionStatus.EXPIRED, duration: 1800 }));
    mockMarkDisconnected.mockImplementation(async (id: string) => ({
      id,
      status: SessionStatus.DISCONNECTED,
      duration: 120,
    }));
    await db('sessions').delete();

    const mod = await import('../../../services/session-timeout.service.js');
    expireUnconnectedSessions = mod.expireUnconnectedSessions;
    reconcileMachineSessions = mod.reconcileMachineSessions;
    startSessionTimeoutMonitor = mod.startSessionTimeoutMonitor;
  });

  // ==========================================
  // expireUnconnectedSessions
  // ==========================================
  describe('expireUnconnectedSessions', () => {
    const now = new Date('2026-12-05T12:00:00.000Z');
    const timeoutMs = 30 * 60 * 1000;

    it('ST-01: 只过期超龄的 created 会话，未超龄的 created 不动', async () => {
      await insertSession({
        id: 'old-created',
        status: SessionStatus.CREATED,
        createdAt: new Date(now.getTime() - timeoutMs - 60000),
      });
      await insertSession({
        id: 'young-created',
        status: SessionStatus.CREATED,
        createdAt: new Date(now.getTime() - timeoutMs + 60000),
      });
      await insertSession({ id: 'edge-created', status: SessionStatus.CREATED, createdAt: now });

      const count = await expireUnconnectedSessions({ timeoutMs, now });

      expect(count).toBe(1);
      expect(mockMarkExpired).toHaveBeenCalledTimes(1);
      // issue #100：这条路径带上原因 connect_timeout（写进 error_message 和 webhook）
      expect(mockMarkExpired).toHaveBeenCalledWith('old-created', 0, 'connect_timeout');
    });

    it('ST-02: connected / 已终态的会话即使超龄也不处理', async () => {
      const old = new Date(now.getTime() - 2 * timeoutMs);
      await insertSession({ id: 'connected', status: SessionStatus.CONNECTED, createdAt: old });
      await insertSession({ id: 'disconnected', status: SessionStatus.DISCONNECTED, createdAt: old });
      await insertSession({ id: 'expired', status: SessionStatus.EXPIRED, createdAt: old });
      await insertSession({ id: 'error', status: SessionStatus.ERROR, createdAt: old });
      // 注：表结构 status 枚举无 completed，落不了库，这里不造

      const count = await expireUnconnectedSessions({ timeoutMs, now });

      expect(count).toBe(0);
      expect(mockMarkExpired).not.toHaveBeenCalled();
      expect(mockCreateWebhookEvent).not.toHaveBeenCalled();
    });

    it('ST-03: 已被其他流程结算为终态的会话不重复计数、不发 webhook、不关浏览器', async () => {
      await insertSession({
        id: 'already-done',
        status: SessionStatus.CREATED,
        createdAt: new Date(now.getTime() - timeoutMs - 1000),
      });
      mockMarkExpired.mockResolvedValueOnce({ id: 'already-done', status: SessionStatus.DISCONNECTED, duration: 5 });

      const count = await expireUnconnectedSessions({ timeoutMs, now });

      expect(count).toBe(0);
      expect(mockCreateWebhookEvent).not.toHaveBeenCalled();
      expect(mockCloseBrowser).not.toHaveBeenCalled();
    });

    it('ST-04: markExpired 返回 null（会话不存在）时跳过', async () => {
      await insertSession({
        id: 'gone',
        status: SessionStatus.CREATED,
        createdAt: new Date(now.getTime() - timeoutMs - 1000),
      });
      mockMarkExpired.mockResolvedValueOnce(null);

      const count = await expireUnconnectedSessions({ timeoutMs, now });

      expect(count).toBe(0);
      expect(mockCreateWebhookEvent).not.toHaveBeenCalled();
    });

    it('ST-05: 机器不在线时不调用 closeBrowser', async () => {
      await insertSession({
        id: 'offline-machine',
        status: SessionStatus.CREATED,
        createdAt: new Date(now.getTime() - timeoutMs - 1000),
        machine_id: 'machine-offline',
      });
      mockIsConnected.mockReturnValue(false);

      const count = await expireUnconnectedSessions({ timeoutMs, now });

      expect(count).toBe(1);
      expect(mockIsConnected).toHaveBeenCalledWith('machine-offline');
      expect(mockCloseBrowser).not.toHaveBeenCalled();
    });

    it('ST-06: 机器在线时通知机器关闭浏览器', async () => {
      await insertSession({
        id: 'online-machine',
        status: SessionStatus.CREATED,
        createdAt: new Date(now.getTime() - timeoutMs - 1000),
        machine_id: 'machine-online',
      });
      mockIsConnected.mockImplementation((id) => id === 'machine-online');

      await expireUnconnectedSessions({ timeoutMs, now });

      expect(mockCloseBrowser).toHaveBeenCalledTimes(1);
      expect(mockCloseBrowser).toHaveBeenCalledWith('machine-online', 'online-machine');
    });

    it('ST-07: 关闭浏览器失败只记日志，仍算过期成功并发 webhook', async () => {
      await insertSession({
        id: 'close-fail',
        status: SessionStatus.CREATED,
        createdAt: new Date(now.getTime() - timeoutMs - 1000),
        machine_id: 'machine-x',
      });
      mockIsConnected.mockReturnValue(true);
      mockCloseBrowser.mockRejectedValueOnce(new Error('gRPC unavailable'));

      const count = await expireUnconnectedSessions({ timeoutMs, now });

      expect(count).toBe(1);
      expect(mockCreateWebhookEvent).toHaveBeenCalledTimes(1);
    });

    it('ST-08: webhook 携带 session_id / duration / expired_at', async () => {
      await insertSession({
        id: 'webhook-session',
        status: SessionStatus.CREATED,
        createdAt: new Date(now.getTime() - timeoutMs - 1000),
        user: 'u42',
      });
      mockMarkExpired.mockResolvedValueOnce({ id: 'webhook-session', status: SessionStatus.EXPIRED, duration: 1800 });

      await expireUnconnectedSessions({ timeoutMs, now });

      expect(mockCreateWebhookEvent).toHaveBeenCalledTimes(1);
      expect(mockCreateWebhookEvent).toHaveBeenCalledWith(userIds.u42, WebhookEventType.SESSION_EXPIRED, {
        session_id: 'webhook-session',
        duration: 1800,
        expired_at: now,
        reason: 'connect_timeout',
      });
    });

    it('ST-09: timeoutMs = 0 直接返回 0，不查询不结算', async () => {
      await insertSession({
        id: 'disabled',
        status: SessionStatus.CREATED,
        createdAt: new Date(now.getTime() - timeoutMs - 1000),
      });

      const count = await expireUnconnectedSessions({ timeoutMs: 0, now });

      expect(count).toBe(0);
      expect(mockMarkExpired).not.toHaveBeenCalled();
    });

    it('ST-10: 单条结算抛错不影响其他会话，异常被吞掉不向外抛', async () => {
      await insertSession({
        id: 'bad',
        status: SessionStatus.CREATED,
        createdAt: new Date(now.getTime() - timeoutMs - 2000),
      });
      await insertSession({
        id: 'good',
        status: SessionStatus.CREATED,
        createdAt: new Date(now.getTime() - timeoutMs - 1000),
      });
      mockMarkExpired.mockImplementation(async (id: string) => {
        if (id === 'bad') throw new Error('db down');
        return { id, status: SessionStatus.EXPIRED, duration: 1 };
      });

      const count = await expireUnconnectedSessions({ timeoutMs, now });

      expect(count).toBe(1);
      expect(mockCreateWebhookEvent).toHaveBeenCalledTimes(1);
      expect(mockCreateWebhookEvent.mock.calls[0][1]).toBe(WebhookEventType.SESSION_EXPIRED);
      expect(mockCreateWebhookEvent.mock.calls[0][2]).toMatchObject({ session_id: 'good' });
    });

    it('ST-11: 没有超龄会话时返回 0', async () => {
      const count = await expireUnconnectedSessions({ timeoutMs, now });
      expect(count).toBe(0);
    });

    it('ST-12: 默认超时从 env 读取（测试环境未设置时为默认 5 分钟：4 分钟的保留，6 分钟的过期）', async () => {
      await insertSession({
        id: 'default-kept',
        status: SessionStatus.CREATED,
        createdAt: new Date(Date.now() - 4 * 60 * 1000),
      });
      await insertSession({
        id: 'default-old',
        status: SessionStatus.CREATED,
        createdAt: new Date(Date.now() - 6 * 60 * 1000),
      });

      const count = await expireUnconnectedSessions();

      expect(count).toBe(1);
      expect(mockMarkExpired).toHaveBeenCalledTimes(1);
      expect(mockMarkExpired.mock.calls[0][0]).toBe('default-old');
    });

    it('ST-46: 行里没有 start_time 时，结算时长按创建时间算（按已占用时长计费，而不是记 0）', async () => {
      await insertSession({
        id: 'no-start-time',
        status: SessionStatus.CREATED,
        createdAt: new Date(now.getTime() - 2 * 60 * 60 * 1000),
      });
      await db('sessions').where({ id: 'no-start-time' }).update({ start_time: null });

      const count = await expireUnconnectedSessions({ timeoutMs, now });

      expect(count).toBe(1);
      expect(mockMarkExpired).toHaveBeenCalledWith('no-start-time', 2 * 60 * 60, 'connect_timeout');
    });
  });

  // ==========================================
  // reconcileMachineSessions
  // ==========================================
  describe('reconcileMachineSessions', () => {
    const now = new Date('2026-12-05T12:00:00.000Z');
    const graceMs = 60000;

    beforeEach(async () => {
      const old = new Date(now.getTime() - graceMs - 1000);
      await insertSession({
        id: 'still-running',
        status: SessionStatus.CONNECTED,
        createdAt: old,
        machine_id: 'machine-1',
      });
      await insertSession({
        id: 'vanished-created',
        status: SessionStatus.CREATED,
        createdAt: old,
        machine_id: 'machine-1',
        user: 'u7',
      });
      await insertSession({
        id: 'vanished-connected',
        status: SessionStatus.CONNECTED,
        createdAt: old,
        machine_id: 'machine-1',
        user: 'u8',
      });
    });

    it('ST-13: 不在机器活跃列表里的 created/connected 会话被结算为断开', async () => {
      const count = await reconcileMachineSessions(
        'machine-1',
        { active_sessions: 1, active_session_ids: ['still-running', 'unknown-session'] },
        { now, graceMs }
      );

      expect(count).toBe(2);
      expect(mockMarkDisconnected).toHaveBeenCalledTimes(2);
      expect(mockMarkDisconnected).toHaveBeenCalledWith('vanished-created', 0);
      expect(mockMarkDisconnected).toHaveBeenCalledWith('vanished-connected', 0);
      expect(mockMarkDisconnected).not.toHaveBeenCalledWith('still-running', expect.anything());
    });

    it('ST-14: webhook 带 session_id / duration / disconnected_at / reason', async () => {
      await reconcileMachineSessions(
        'machine-1',
        { active_sessions: 1, active_session_ids: ['still-running'] },
        { now, graceMs }
      );

      // 两条缺失会话都会发事件，这里只核对 vanished-created 那条
      expect(mockCreateWebhookEvent).toHaveBeenCalledWith(userIds.u7, WebhookEventType.SESSION_DISCONNECTED, {
        session_id: 'vanished-created',
        duration: 120,
        disconnected_at: now,
        reason: 'machine_session_missing',
      });
    });

    it('ST-15: 旧机器端（心跳不带 active_session_ids）直接跳过', async () => {
      const count = await reconcileMachineSessions('machine-1', { active_sessions: 2 }, { now, graceMs });

      expect(count).toBe(0);
      expect(mockMarkDisconnected).not.toHaveBeenCalled();
      expect(mockCreateWebhookEvent).not.toHaveBeenCalled();
    });

    it('ST-16: active_session_ids 为空但 active_sessions > 0（旧机器端）跳过，不误杀', async () => {
      const count = await reconcileMachineSessions(
        'machine-1',
        { active_sessions: 2, active_session_ids: [] },
        { now, graceMs }
      );

      expect(count).toBe(0);
      expect(mockMarkDisconnected).not.toHaveBeenCalled();
    });

    it('ST-17: 机器确实没有会话（列表为空且 active_sessions = 0）时全部结算', async () => {
      const count = await reconcileMachineSessions(
        'machine-1',
        { active_sessions: 0, active_session_ids: [] },
        { now, graceMs }
      );

      expect(count).toBe(3);
    });

    it('ST-18: 宽限期内创建的会话不动', async () => {
      await db('sessions')
        .where({ id: 'vanished-created' })
        .update({ created_at: new Date(now.getTime() - 1000) });
      await db('sessions')
        .where({ id: 'vanished-connected' })
        .update({ created_at: new Date(now.getTime() - graceMs + 500) });

      const count = await reconcileMachineSessions(
        'machine-1',
        { active_sessions: 1, active_session_ids: ['still-running'] },
        { now, graceMs }
      );

      expect(count).toBe(0);
      expect(mockMarkDisconnected).not.toHaveBeenCalled();
    });

    it('ST-26: 默认宽限期 3 分钟：创建 2 分钟、不在机器列表里的 created 会话不被结算（浏览器可能还在启动）', async () => {
      // 不传 graceMs，走默认宽限
      await insertSession({
        id: 'still-launching',
        status: SessionStatus.CREATED,
        createdAt: new Date(now.getTime() - 2 * 60 * 1000),
        machine_id: 'machine-3',
      });

      const count = await reconcileMachineSessions(
        'machine-3',
        { active_sessions: 0, active_session_ids: [] },
        { now }
      );

      expect(count).toBe(0);
      expect(mockMarkDisconnected).not.toHaveBeenCalled();
    });

    it('ST-27: 默认宽限期 3 分钟：创建超过 3 分钟、不在机器列表里的会话会被结算', async () => {
      await insertSession({
        id: 'really-gone',
        status: SessionStatus.CREATED,
        createdAt: new Date(now.getTime() - 3 * 60 * 1000 - 1000),
        machine_id: 'machine-3',
      });

      const count = await reconcileMachineSessions(
        'machine-3',
        { active_sessions: 0, active_session_ids: [] },
        { now }
      );

      expect(count).toBe(1);
      expect(mockMarkDisconnected).toHaveBeenCalledWith('really-gone', 0);
    });

    it('ST-19: 不处理其它机器的会话', async () => {
      await insertSession({
        id: 'other-machine',
        status: SessionStatus.CONNECTED,
        createdAt: new Date(now.getTime() - graceMs - 1000),
        machine_id: 'machine-2',
      });

      const count = await reconcileMachineSessions(
        'machine-2',
        { active_sessions: 0, active_session_ids: [] },
        { now, graceMs }
      );

      expect(count).toBe(1);
      expect(mockMarkDisconnected).toHaveBeenCalledWith('other-machine', 0);
    });

    it('ST-20: 已终态（断开保活 / 过期）的会话不参与对账', async () => {
      const old = new Date(now.getTime() - graceMs - 1000);
      await insertSession({
        id: 'keepalive',
        status: SessionStatus.DISCONNECTED,
        createdAt: old,
        machine_id: 'machine-1',
      });
      await insertSession({ id: 'done', status: SessionStatus.EXPIRED, createdAt: old, machine_id: 'machine-1' });

      await reconcileMachineSessions('machine-1', { active_sessions: 0, active_session_ids: [] }, { now, graceMs });

      expect(mockMarkDisconnected).not.toHaveBeenCalledWith('keepalive', expect.anything());
      expect(mockMarkDisconnected).not.toHaveBeenCalledWith('done', expect.anything());
    });

    it('ST-21: 已被其他流程结算的会话不重复计数、不发 webhook', async () => {
      mockMarkDisconnected.mockResolvedValueOnce({ id: 'x', status: SessionStatus.EXPIRED, duration: 3 });
      mockMarkDisconnected.mockResolvedValueOnce({ id: 'y', status: SessionStatus.DISCONNECTED, duration: 4 });

      const count = await reconcileMachineSessions(
        'machine-1',
        { active_sessions: 0, active_session_ids: [] },
        { now, graceMs }
      );

      expect(count).toBe(2);
      expect(mockCreateWebhookEvent).toHaveBeenCalledTimes(2);
    });

    it('ST-22: 单条结算抛错不影响其他会话', async () => {
      mockMarkDisconnected.mockRejectedValueOnce(new Error('db down'));

      const count = await reconcileMachineSessions(
        'machine-1',
        { active_sessions: 1, active_session_ids: ['still-running'] },
        { now, graceMs }
      );

      expect(count).toBe(1);
    });

    it('ST-23: 该机器没有需要对账的会话时返回 0', async () => {
      const count = await reconcileMachineSessions(
        'machine-none',
        { active_sessions: 0, active_session_ids: [] },
        { now, graceMs }
      );

      expect(count).toBe(0);
      expect(mockMarkDisconnected).not.toHaveBeenCalled();
    });
  });

  // ==========================================
  // settleExpiredSession
  // ==========================================
  // ==========================================
  // 对账反方向：机器上有、管理端已不认为活跃的幽灵浏览器
  // ==========================================
  describe('reconcileMachineSessions - 关闭幽灵浏览器', () => {
    const now = new Date();
    const ago = (ms: number) => new Date(now.getTime() - ms);

    beforeEach(() => {
      // 心跳来自在线机器
      mockIsConnected.mockReturnValue(true);
      mockCloseBrowser.mockResolvedValue(true);
      mockMarkDisconnected.mockResolvedValue({ id: 'x', status: SessionStatus.DISCONNECTED, duration: 0 });
    });

    /** 库里行存在且已是终态、但机器上还活着的会话 */
    async function insertTerminalRow(id: string, status: SessionStatus, updatedAt: Date, machine = 'machine-ghost') {
      await insertSession({ id, status, createdAt: ago(60 * 60 * 1000), machine_id: machine, updatedAt });
    }

    it('ST-33: status=error 且 updated_at 是 2 分钟前的会话 → 通知机器关闭，参数为 (machineId, sessionId)', async () => {
      await insertTerminalRow('ghost-error', SessionStatus.ERROR, ago(2 * 60 * 1000));

      await reconcileMachineSessions(
        'machine-ghost',
        { active_sessions: 1, active_session_ids: ['ghost-error'] },
        { now }
      );

      expect(mockCloseBrowser).toHaveBeenCalledTimes(1);
      expect(mockCloseBrowser).toHaveBeenCalledWith('machine-ghost', 'ghost-error');
      expect(mockMarkDisconnected).not.toHaveBeenCalled();
    });

    it('ST-34: status=disconnected（保活期内可重连）无论新旧都不动', async () => {
      await insertTerminalRow('keepalive-old', SessionStatus.DISCONNECTED, ago(2 * 60 * 1000));
      await insertTerminalRow('keepalive-new', SessionStatus.DISCONNECTED, ago(1000));

      await reconcileMachineSessions(
        'machine-ghost',
        { active_sessions: 2, active_session_ids: ['keepalive-old', 'keepalive-new'] },
        { now }
      );

      expect(mockCloseBrowser).not.toHaveBeenCalled();
    });

    it('ST-35: 机器上报的 id 在库里不存在 → 关闭', async () => {
      await reconcileMachineSessions(
        'machine-ghost',
        { active_sessions: 1, active_session_ids: ['no-such-row'] },
        { now }
      );

      expect(mockCloseBrowser).toHaveBeenCalledWith('machine-ghost', 'no-such-row');
    });

    it('ST-36: created / connected 会话不关闭', async () => {
      await insertTerminalRow('live-created', SessionStatus.CREATED, ago(10 * 60 * 1000));
      await insertTerminalRow('live-connected', SessionStatus.CONNECTED, ago(10 * 60 * 1000));

      await reconcileMachineSessions(
        'machine-ghost',
        { active_sessions: 2, active_session_ids: ['live-created', 'live-connected'] },
        { now }
      );

      expect(mockCloseBrowser).not.toHaveBeenCalled();
      expect(mockMarkDisconnected).not.toHaveBeenCalled();
    });

    it('ST-44: 上报的 id 在库里是另一台机器名下的活跃会话 → 不关闭（只看会话自己的状态，不看记在哪台机器名下）', async () => {
      // 集成测试里两个机器端跑在同一进程、共用会话状态：B 的心跳会带上 A 的会话。
      // 以前这条查询按 machine_id 过滤，A 的会话在 B 名下"查不到行"被当成幽灵，活会话的浏览器被关掉
      await insertTerminalRow('live-on-other-machine', SessionStatus.CONNECTED, ago(10 * 1000), 'machine-1');
      await insertTerminalRow('creating-on-other-machine', SessionStatus.CREATED, ago(10 * 1000), 'machine-1');

      await reconcileMachineSessions(
        'machine-ghost',
        { active_sessions: 2, active_session_ids: ['live-on-other-machine', 'creating-on-other-machine'] },
        { now }
      );

      expect(mockCloseBrowser).not.toHaveBeenCalled();
      expect(mockMarkDisconnected).not.toHaveBeenCalled();
    });

    it('ST-45: 上报的 id 在库里是另一台机器名下、早已结算的会话 → 关闭，命令发给上报它的那台机器', async () => {
      // 机器换了 machine id：旧 id 名下的会话已按离线结算成 error，浏览器还活着，由新 id 的心跳负责关
      await insertTerminalRow('settled-on-old-id', SessionStatus.ERROR, ago(2 * 60 * 1000), 'machine-1');

      await reconcileMachineSessions(
        'machine-ghost',
        { active_sessions: 1, active_session_ids: ['settled-on-old-id'] },
        { now }
      );

      expect(mockCloseBrowser).toHaveBeenCalledWith('machine-ghost', 'settled-on-old-id');
    });

    it('ST-37: status=error 但 updated_at 是 10 秒前（状态流转中）→ 暂不关闭', async () => {
      await insertTerminalRow('just-error', SessionStatus.ERROR, ago(10 * 1000));

      await reconcileMachineSessions(
        'machine-ghost',
        { active_sessions: 1, active_session_ids: ['just-error'] },
        { now }
      );

      expect(mockCloseBrowser).not.toHaveBeenCalled();
    });

    it('ST-38: 每条心跳最多关闭 20 个，其余留给下条心跳', async () => {
      const ids = Array.from({ length: 21 }, (_, i) => `ghost-${i}`);
      await Promise.all(ids.map((id) => insertTerminalRow(id, SessionStatus.EXPIRED, ago(5 * 60 * 1000))));

      await reconcileMachineSessions('machine-ghost', { active_sessions: 21, active_session_ids: ids }, { now });
      expect(mockCloseBrowser).toHaveBeenCalledTimes(20);

      mockCloseBrowser.mockClear();
      await reconcileMachineSessions('machine-ghost', { active_sessions: 1, active_session_ids: ids }, { now });
      expect(mockCloseBrowser).toHaveBeenCalledTimes(20);
    });

    it('ST-39: closeBrowser 抛错不影响其余幽灵的关闭', async () => {
      const { logger } = await import('@shared/utils/logger.js');
      await insertTerminalRow('ghost-a', SessionStatus.ERROR, ago(2 * 60 * 1000));
      await insertTerminalRow('ghost-b', SessionStatus.ERROR, ago(2 * 60 * 1000));
      mockCloseBrowser.mockRejectedValueOnce(new Error('gRPC unavailable'));

      await reconcileMachineSessions(
        'machine-ghost',
        { active_sessions: 2, active_session_ids: ['ghost-a', 'ghost-b'] },
        { now }
      );

      expect(mockCloseBrowser).toHaveBeenCalledTimes(2);
      expect(logger.warn).toHaveBeenCalled();
    });

    it('ST-40: 幽灵清理不依赖宽限期：刚结算 31 秒的会话在宽限期内也会被关闭', async () => {
      await insertSession({
        id: 'fresh-error',
        status: SessionStatus.ERROR,
        createdAt: ago(40 * 1000),
        machine_id: 'machine-ghost',
        updatedAt: ago(31 * 1000),
      });

      await reconcileMachineSessions(
        'machine-ghost',
        { active_sessions: 1, active_session_ids: ['fresh-error'] },
        { now }
      );

      expect(mockCloseBrowser).toHaveBeenCalledWith('machine-ghost', 'fresh-error');
    });

    it('ST-41: 旧机器端心跳（不带 active_session_ids）不做任何事', async () => {
      await insertTerminalRow('ghost-error', SessionStatus.ERROR, ago(2 * 60 * 1000));

      await reconcileMachineSessions('machine-ghost', { active_sessions: 1 }, { now });

      expect(mockCloseBrowser).not.toHaveBeenCalled();
    });

    it('ST-42: updated_at 是不带时区的文本时间且是 2 分钟前 → 照样关闭', async () => {
      await insertTerminalRow('ghost-text-time', SessionStatus.ERROR, ago(2 * 60 * 1000));
      // 绕开 knex 的 Date 绑定写入文本时间：与 MySQL dateStrings、SQLite 的 CURRENT_TIMESTAMP 默认值同一种形态
      await db.raw("UPDATE sessions SET updated_at = datetime('now', '-2 minutes') WHERE id = ?", ['ghost-text-time']);

      await reconcileMachineSessions(
        'machine-ghost',
        { active_sessions: 1, active_session_ids: ['ghost-text-time'] },
        { now }
      );

      expect(mockCloseBrowser).toHaveBeenCalledWith('machine-ghost', 'ghost-text-time');
    });

    it('ST-43: updated_at 是不带时区的文本时间且是 10 秒前 → 暂不关闭', async () => {
      await insertTerminalRow('ghost-text-recent', SessionStatus.ERROR, ago(2 * 60 * 1000));
      await db.raw("UPDATE sessions SET updated_at = datetime('now', '-10 seconds') WHERE id = ?", [
        'ghost-text-recent',
      ]);

      await reconcileMachineSessions(
        'machine-ghost',
        { active_sessions: 1, active_session_ids: ['ghost-text-recent'] },
        { now }
      );

      expect(mockCloseBrowser).not.toHaveBeenCalled();
    });
  });

  describe('settleExpiredSession', () => {
    const now = new Date('2026-12-05T12:00:00.000Z');
    const session = { id: 'sess-exp', user_id: 5, machine_id: 'machine-online' };

    beforeEach(() => {
      mockIsConnected.mockReturnValue(true);
      mockMarkExpired.mockResolvedValue({ id: 'sess-exp', status: SessionStatus.EXPIRED, duration: 60 });
    });

    it('ST-28: 结算成功后发 SESSION_EXPIRED webhook，webhook 的 duration 取结算结果', async () => {
      const { settleExpiredSession } = await import('../../../services/session-timeout.service.js');

      const settled = await settleExpiredSession(session, { duration: 60, now });

      expect(settled).toBe(true);
      expect(mockMarkExpired).toHaveBeenCalledWith('sess-exp', 60);
      expect(mockCreateWebhookEvent).toHaveBeenCalledWith(5, WebhookEventType.SESSION_EXPIRED, {
        session_id: 'sess-exp',
        duration: 60,
        expired_at: now,
      });
    });

    it('ST-29: notifyMachine=false（机器端已自行关闭）时不调用 closeBrowser', async () => {
      const { settleExpiredSession } = await import('../../../services/session-timeout.service.js');

      await settleExpiredSession(session, { duration: 60, now, notifyMachine: false });

      expect(mockCloseBrowser).not.toHaveBeenCalled();
      expect(mockCreateWebhookEvent).toHaveBeenCalledTimes(1);
    });

    it('ST-30: notifyMachine=true 且机器在线时通知机器关闭浏览器', async () => {
      const { settleExpiredSession } = await import('../../../services/session-timeout.service.js');

      await settleExpiredSession(session, { duration: 60, now, notifyMachine: true });

      expect(mockCloseBrowser).toHaveBeenCalledWith('machine-online', 'sess-exp');
    });

    it('ST-31: 会话已是终态（markExpired 未改成 expired）时返回 false，不发 webhook、不关浏览器', async () => {
      mockMarkExpired.mockResolvedValue({ id: 'sess-exp', status: SessionStatus.DISCONNECTED, duration: 1 });
      const { settleExpiredSession } = await import('../../../services/session-timeout.service.js');

      const settled = await settleExpiredSession(session, { duration: 60, now, notifyMachine: true });

      expect(settled).toBe(false);
      expect(mockCreateWebhookEvent).not.toHaveBeenCalled();
      expect(mockCloseBrowser).not.toHaveBeenCalled();
    });

    it('ST-49: 会话已被别的路径结算过（markExpired 返回 null）时返回 false，不重复发 webhook、不关浏览器', async () => {
      // 提前回收的流消息和 RPC 响应各上报一次：第二次 markExpired 什么都没改
      mockMarkExpired.mockResolvedValue(null);
      const { settleExpiredSession } = await import('../../../services/session-timeout.service.js');

      const settled = await settleExpiredSession(session, {
        duration: 0,
        now,
        notifyMachine: true,
        reason: 'resource_pressure',
      });

      expect(settled).toBe(false);
      expect(mockCreateWebhookEvent).not.toHaveBeenCalled();
      expect(mockCloseBrowser).not.toHaveBeenCalled();
    });

    it('ST-47: reason 透传给 markExpired 并加进 webhook payload', async () => {
      const { settleExpiredSession } = await import('../../../services/session-timeout.service.js');

      await settleExpiredSession(session, { duration: 0, now, notifyMachine: false, reason: 'resource_pressure' });

      expect(mockMarkExpired).toHaveBeenCalledWith('sess-exp', 0, 'resource_pressure');
      expect(mockCreateWebhookEvent).toHaveBeenCalledWith(5, WebhookEventType.SESSION_EXPIRED, {
        session_id: 'sess-exp',
        duration: 60,
        expired_at: now,
        reason: 'resource_pressure',
      });
    });

    it('ST-48: 不传 reason 时 markExpired 只带两个参数、webhook payload 没有 reason 字段（不回归）', async () => {
      const { settleExpiredSession } = await import('../../../services/session-timeout.service.js');

      await settleExpiredSession(session, { duration: 60, now });

      expect(mockMarkExpired).toHaveBeenCalledWith('sess-exp', 60);
      expect(mockMarkExpired.mock.calls[0]).toHaveLength(2);
      const payload = mockCreateWebhookEvent.mock.calls[0][2] as Record<string, unknown>;
      expect(payload).not.toHaveProperty('reason');
    });

    it('ST-32: 关闭浏览器失败只记 warn，仍算结算成功', async () => {
      const { logger } = await import('@shared/utils/logger.js');
      mockCloseBrowser.mockRejectedValueOnce(new Error('gRPC unavailable'));
      const { settleExpiredSession } = await import('../../../services/session-timeout.service.js');

      const settled = await settleExpiredSession(session, { duration: 60, now, notifyMachine: true });

      expect(settled).toBe(true);
      expect(logger.warn).toHaveBeenCalled();
    });
  });

  // ==========================================
  // startSessionTimeoutMonitor
  // ==========================================
  describe('startSessionTimeoutMonitor', () => {
    it('ST-24: 按间隔定时调用 expireUnconnectedSessions，clearInterval 后停止', async () => {
      vi.useFakeTimers();
      try {
        await insertSession({
          id: 'monitor-target',
          status: SessionStatus.CREATED,
          createdAt: new Date(Date.now() - 31 * 60 * 1000),
        });

        const timer = startSessionTimeoutMonitor(1000);
        expect(vi.getTimerCount()).toBe(1);
        expect(mockMarkExpired).not.toHaveBeenCalled();

        await vi.advanceTimersByTimeAsync(3000);
        expect(mockMarkExpired).toHaveBeenCalledTimes(3);

        clearInterval(timer);
        await vi.advanceTimersByTimeAsync(3000);
        expect(mockMarkExpired).toHaveBeenCalledTimes(3);
      } finally {
        vi.useRealTimers();
      }
    });

    it('ST-25: expireUnconnectedSessions 抛错时定时器不中断', async () => {
      vi.useFakeTimers();
      try {
        await insertSession({
          id: 'boom',
          status: SessionStatus.CREATED,
          createdAt: new Date(Date.now() - 31 * 60 * 1000),
        });
        mockMarkExpired.mockRejectedValue(new Error('unexpected'));
        const logger = (await import('@shared/utils/logger.js')).logger;

        const timer = startSessionTimeoutMonitor(1000);
        await vi.advanceTimersByTimeAsync(2000);

        expect(mockMarkExpired).toHaveBeenCalledTimes(2);
        expect(vi.getTimerCount()).toBe(1);
        expect(logger.error).toHaveBeenCalled();
        clearInterval(timer);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});

describe('toEpochMs', () => {
  // 动态引入：这个文件顶部的 vi.mock 工厂引用了下面才声明的 mock 变量，静态 import 会让工厂提前执行
  let toEpochMs: typeof import('../../../services/session-timeout.service.js').toEpochMs;

  beforeAll(async () => {
    toEpochMs = (await import('../../../services/session-timeout.service.js')).toEpochMs;
  });
  it('TO-01: 毫秒数原样返回', () => {
    expect(toEpochMs(1796468400000)).toBe(1796468400000);
    expect(toEpochMs('1796468400000')).toBe(1796468400000);
  });

  it('TO-02: Date 取 getTime()', () => {
    expect(toEpochMs(new Date('2026-12-05T11:00:00.000Z'))).toBe(Date.UTC(2026, 11, 5, 11, 0, 0));
  });

  it('TO-03: 不带时区的 "YYYY-MM-DD HH:mm:ss" 按 UTC 解析', () => {
    expect(toEpochMs('2026-12-05 11:00:00')).toBe(Date.UTC(2026, 11, 5, 11, 0, 0));
    expect(toEpochMs('2026-12-05 11:00:00.123')).toBe(Date.UTC(2026, 11, 5, 11, 0, 0, 123));
  });

  it('TO-04: 带 Z 的 ISO 字符串照常解析', () => {
    expect(toEpochMs('2026-12-05T11:00:00.000Z')).toBe(Date.UTC(2026, 11, 5, 11, 0, 0));
  });

  it('TO-05: 认不出的形态返回 null', () => {
    expect(toEpochMs('not a time')).toBeNull();
    expect(toEpochMs(null)).toBeNull();
    expect(toEpochMs(undefined)).toBeNull();
    expect(toEpochMs({})).toBeNull();
  });
});
