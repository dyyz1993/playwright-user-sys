/**
 * machine-offline.service 单元测试
 * 机器离线时的统一会话结算入口
 */
import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { SessionStatus, WebhookEventType } from '../../../shared/types/index.js';

vi.mock('../../../models/session/index.js', () => ({
  SessionModel: {
    findActiveSessionsByMachineId: vi.fn(),
    findByMachineId: vi.fn(),
    markError: vi.fn(),
    markDisconnected: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock('../../../models/user.model.js', () => ({
  UserModel: {
    deductCredits: vi.fn(),
  },
}));

vi.mock('../../../models/machine.model.js', () => ({
  MachineModel: {
    decrementInstanceCount: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock('../../../utils/webhook.js', () => ({
  createWebhookEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../services/memory-store.service.js', () => ({
  memoryStore: {
    getSession: vi.fn().mockReturnValue(undefined),
    updateSessionStatus: vi.fn(),
    getAllSessions: vi.fn().mockReturnValue([]),
    markMachineOffline: vi.fn(),
    getMachine: vi.fn().mockReturnValue(undefined),
  },
}));

const mockIsConnected = vi.fn<boolean, [string], boolean>(() => false);

vi.mock('../../../services/machine-grpc/index.js', () => ({
  connectionManager: { isConnected: mockIsConnected },
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

const REASON = '机器离线：心跳超时';

function activeSession(id: string, extra: Record<string, unknown> = {}) {
  return { id, user_id: 7, machine_id: 'm1', status: SessionStatus.CONNECTED, start_time: new Date(), ...extra };
}

describe('handleMachineOfflineSessions', () => {
  let SessionModel: ReturnType<typeof vi.fn>;
  let UserModel: ReturnType<typeof vi.fn>;
  let MachineModel: ReturnType<typeof vi.fn>;
  let memoryStore: Record<string, ReturnType<typeof vi.fn>>;
  let createWebhookEvent: ReturnType<typeof vi.fn>;
  let logger: ReturnType<typeof vi.fn>;
  let handleMachineOfflineSessions: typeof import('../../../services/machine-offline.service.js').handleMachineOfflineSessions;

  beforeEach(async () => {
    vi.clearAllMocks();

    SessionModel = (await import('../../../models/session/index.js')).SessionModel;
    UserModel = (await import('../../../models/user.model.js')).UserModel;
    MachineModel = (await import('../../../models/machine.model.js')).MachineModel;
    memoryStore = (await import('../../../services/memory-store.service.js')).memoryStore;
    createWebhookEvent = (await import('../../../utils/webhook.js')).createWebhookEvent;
    logger = (await import('@shared/utils/logger.js')).logger;
    handleMachineOfflineSessions = (await import('../../../services/machine-offline.service.js'))
      .handleMachineOfflineSessions;

    // 默认：结算成功、会话落为 error
    vi.mocked(SessionModel.markDisconnected).mockImplementation(async (id: string) => ({
      id,
      status: SessionStatus.ERROR,
      duration: 120,
    }));
  });

  it('以数据库为准：只调 findActiveSessionsByMachineId 取会话', async () => {
    vi.mocked(SessionModel.findActiveSessionsByMachineId).mockResolvedValue([
      activeSession('s1'),
      activeSession('s2'),
    ] as never);

    await handleMachineOfflineSessions('m1', REASON, { force: true });

    expect(SessionModel.findActiveSessionsByMachineId).toHaveBeenCalledTimes(1);
    expect(SessionModel.findActiveSessionsByMachineId).toHaveBeenCalledWith('m1');
    // 不该发生的事：不再走内存态 / 其它查询拼会话
    expect(SessionModel.findByMachineId).not.toHaveBeenCalled();
    expect(memoryStore.getAllSessions).not.toHaveBeenCalled();
  });

  it('每个会话用 markDisconnected 的 error 模式结算', async () => {
    vi.mocked(SessionModel.findActiveSessionsByMachineId).mockResolvedValue([
      activeSession('s1', { status: SessionStatus.CREATED }),
      activeSession('s2', { status: SessionStatus.CONNECTED }),
    ] as never);

    await handleMachineOfflineSessions('m1', REASON, { force: true });

    expect(SessionModel.markDisconnected).toHaveBeenCalledTimes(2);
    expect(SessionModel.markDisconnected).toHaveBeenCalledWith('s1', 0, {
      status: SessionStatus.ERROR,
      error: REASON,
    });
    expect(SessionModel.markDisconnected).toHaveBeenCalledWith('s2', 0, {
      status: SessionStatus.ERROR,
      error: REASON,
    });
  });

  it('不额外调用 deductCredits / decrementInstanceCount / markError', async () => {
    vi.mocked(SessionModel.findActiveSessionsByMachineId).mockResolvedValue([activeSession('s1')] as never);

    await handleMachineOfflineSessions('m1', REASON, { force: true });

    // 不该发生的事：重复扣点
    expect(UserModel.deductCredits).not.toHaveBeenCalled();
    expect(MachineModel.decrementInstanceCount).not.toHaveBeenCalled();
    expect(MachineModel.update).not.toHaveBeenCalled();
    expect(SessionModel.markError).not.toHaveBeenCalled();
    expect(SessionModel.update).not.toHaveBeenCalled();
  });

  it('单个会话结算失败不影响其它会话，失败的不发 webhook', async () => {
    vi.mocked(SessionModel.findActiveSessionsByMachineId).mockResolvedValue([
      activeSession('s1'),
      activeSession('s2'),
      activeSession('s3'),
    ] as never);
    vi.mocked(SessionModel.markDisconnected).mockImplementation(async (id: string) => {
      if (id === 's2') {
        throw new Error('db down');
      }
      return { id, status: SessionStatus.ERROR, duration: 60 };
    });

    const count = await handleMachineOfflineSessions('m1', REASON, { force: true });

    expect(count).toBe(2);
    expect(SessionModel.markDisconnected).toHaveBeenCalledTimes(3);
    expect(vi.mocked(createWebhookEvent).mock.calls.map((c) => c[2].session_id)).toEqual(['s1', 's3']);
    expect(logger.error).toHaveBeenCalledWith(`结算机器 m1 上的会话 s2 失败:`, expect.any(Error));
  });

  it('已被其他请求结算的会话跳过 webhook', async () => {
    vi.mocked(SessionModel.findActiveSessionsByMachineId).mockResolvedValue([
      activeSession('s1'),
      activeSession('s2'),
    ] as never);
    vi.mocked(SessionModel.markDisconnected).mockImplementation(async (id: string) =>
      id === 's1'
        ? { id, status: SessionStatus.EXPIRED, duration: 5 }
        : { id, status: SessionStatus.ERROR, duration: 5 }
    );

    const count = await handleMachineOfflineSessions('m1', REASON, { force: true });

    expect(count).toBe(1);
    expect(createWebhookEvent).toHaveBeenCalledTimes(1);
    expect(vi.mocked(createWebhookEvent).mock.calls[0][2].session_id).toBe('s2');
  });

  it('webhook 每个结算成功的会话恰好一次，类型为 SESSION_ERROR', async () => {
    vi.mocked(SessionModel.findActiveSessionsByMachineId).mockResolvedValue([
      activeSession('s1'),
      activeSession('s2'),
    ] as never);

    await handleMachineOfflineSessions('m1', REASON, { force: true });

    expect(createWebhookEvent).toHaveBeenCalledTimes(2);
    for (const call of vi.mocked(createWebhookEvent).mock.calls) {
      expect(call[0]).toBe(7);
      expect(call[1]).toBe(WebhookEventType.SESSION_ERROR);
      expect(call[2]).toEqual({
        session_id: expect.any(String),
        error: REASON,
        error_at: expect.any(Date),
        duration: 120,
      });
    }
  });

  it('webhook 失败不影响结算结果', async () => {
    vi.mocked(SessionModel.findActiveSessionsByMachineId).mockResolvedValue([activeSession('s1')] as never);
    vi.mocked(createWebhookEvent).mockRejectedValueOnce(new Error('webhook down'));

    await expect(handleMachineOfflineSessions('m1', REASON, { force: true })).resolves.toBe(1);
    expect(logger.error).toHaveBeenCalledWith(`发送会话 s1 的离线 webhook 失败:`, expect.any(Error));
  });

  it('内存态里有这条会话时同步为 ERROR，没有则不写', async () => {
    vi.mocked(SessionModel.findActiveSessionsByMachineId).mockResolvedValue([
      activeSession('s1'),
      activeSession('s2'),
    ] as never);
    vi.mocked(memoryStore.getSession).mockImplementation((id: string) =>
      id === 's1' ? { id, machine_id: 'm1', status: SessionStatus.CONNECTED, last_activity: new Date() } : undefined
    );

    await handleMachineOfflineSessions('m1', REASON, { force: true });

    expect(memoryStore.updateSessionStatus).toHaveBeenCalledTimes(1);
    const updated = vi.mocked(memoryStore.updateSessionStatus).mock.calls[0][0];
    expect(updated.id).toBe('s1');
    expect(updated.status).toBe(SessionStatus.ERROR);
    expect(updated.machine_id).toBe('m1');
  });

  it('没有活跃会话时返回 0 且不发 webhook', async () => {
    vi.mocked(SessionModel.findActiveSessionsByMachineId).mockResolvedValue([]);

    await expect(handleMachineOfflineSessions('m1', REASON, { force: true })).resolves.toBe(0);
    expect(SessionModel.markDisconnected).not.toHaveBeenCalled();
    expect(createWebhookEvent).not.toHaveBeenCalled();
  });

  it('同一台机器并发触发只结算一次（不重复发 webhook）', async () => {
    vi.mocked(SessionModel.findActiveSessionsByMachineId).mockResolvedValue([activeSession('s1')] as never);
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(SessionModel.markDisconnected).mockImplementation(async (id: string) => {
      await gate;
      return { id, status: SessionStatus.ERROR, duration: 1 };
    });

    const first = handleMachineOfflineSessions('m1', REASON, { force: true });
    const second = handleMachineOfflineSessions('m1', REASON, { force: true });
    release();

    await expect(first).resolves.toBe(1);
    await expect(second).resolves.toBe(0);
    expect(SessionModel.markDisconnected).toHaveBeenCalledTimes(1);
    expect(createWebhookEvent).toHaveBeenCalledTimes(1);

    // 进行中的处理结束后可以再次触发
    await expect(handleMachineOfflineSessions('m1', REASON, { force: true })).resolves.toBe(1);
  });

  it('不同机器互不影响：一台机器处理中不阻塞另一台', async () => {
    vi.mocked(SessionModel.findActiveSessionsByMachineId).mockImplementation(async (machineId: string) =>
      machineId === 'm1' ? [activeSession('s1')] : [activeSession('s2', { machine_id: 'm2' })]
    );
    // 让 m1 的结算停在 markDisconnected 上
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.mocked(SessionModel.markDisconnected).mockImplementation(async (id: string) => {
      if (id === 's1') {
        await gate;
      }
      return { id, status: SessionStatus.ERROR, duration: 1 };
    });

    const first = handleMachineOfflineSessions('m1', REASON, { force: true });
    // 等上一条调用的动态 import 完成（vitest 对同一 mock 模块的并发首次 import 不稳定）
    await new Promise((resolve) => setTimeout(resolve, 10));
    const second = handleMachineOfflineSessions('m2', '机器离线：连接断开', { force: true });

    // m2 不必等 m1 结算完成
    await expect(second).resolves.toBe(1);
    release();
    await expect(first).resolves.toBe(1);

    expect(SessionModel.markDisconnected).toHaveBeenCalledTimes(2);
    expect(createWebhookEvent).toHaveBeenCalledTimes(2);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe('离线结算前的重连窗口', () => {
  let SessionModel: ReturnType<typeof vi.fn>;
  let memoryStore: Record<string, ReturnType<typeof vi.fn>>;
  let createWebhookEvent: ReturnType<typeof vi.fn>;
  let handleMachineOfflineSessions: typeof import('../../../services/machine-offline.service.js').handleMachineOfflineSessions;
  let resetOfflineGraceForTests: typeof import('../../../services/machine-offline.service.js').resetOfflineGraceForTests;
  let RECONNECT_GRACE_MS: number;

  beforeAll(async () => {
    const offline = await import('../../../services/machine-offline.service.js');
    handleMachineOfflineSessions = offline.handleMachineOfflineSessions;
    resetOfflineGraceForTests = offline.resetOfflineGraceForTests;
    RECONNECT_GRACE_MS = offline.RECONNECT_GRACE_MS;
    ({ SessionModel } = await import('../../../models/session/index.js'));
    ({ memoryStore } = await import('../../../services/memory-store.service.js'));
    ({ createWebhookEvent } = await import('../../../utils/webhook.js'));
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    mockIsConnected.mockReturnValue(false);
    vi.mocked(SessionModel.markDisconnected).mockImplementation(async (id: string) => ({
      id,
      status: SessionStatus.ERROR,
      duration: 120,
    }));
    vi.mocked(SessionModel.findActiveSessionsByMachineId).mockResolvedValue([activeSession('s1')] as never);
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-05T12:00:00Z'));
    // 默认把「模块加载时刻」拨到很久以前：窗口只取决于机器自己的心跳
    resetOfflineGraceForTests(Date.now() - RECONNECT_GRACE_MS * 10);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  function machineWithLastHeartbeat(ageMs: number) {
    vi.mocked(memoryStore.getMachine).mockReturnValue({ last_heartbeat: new Date(Date.now() - ageMs) } as never);
  }

  it('GR-01: 机器 10 秒前还有心跳 → 先不结算；窗口过后仍没连上才结算', async () => {
    machineWithLastHeartbeat(10_000);

    await expect(handleMachineOfflineSessions('m1', REASON)).resolves.toBe(0);
    expect(SessionModel.markDisconnected).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(RECONNECT_GRACE_MS);

    expect(SessionModel.markDisconnected).toHaveBeenCalledTimes(1);
    expect(createWebhookEvent).toHaveBeenCalledTimes(1);
  });

  it('GR-02: 窗口内重连成功 → 不结算', async () => {
    machineWithLastHeartbeat(10_000);
    await handleMachineOfflineSessions('m1', REASON);

    mockIsConnected.mockReturnValue(true);
    await vi.advanceTimersByTimeAsync(RECONNECT_GRACE_MS);

    expect(SessionModel.markDisconnected).not.toHaveBeenCalled();
    expect(createWebhookEvent).not.toHaveBeenCalled();
  });

  it('GR-03: 最后一次心跳已经超过窗口 → 立即结算', async () => {
    machineWithLastHeartbeat(RECONNECT_GRACE_MS + 1000);

    await expect(handleMachineOfflineSessions('m1', REASON)).resolves.toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('GR-04: 管理端刚启动、内存里还没有这台机器 → 窗口内不结算', async () => {
    resetOfflineGraceForTests(); // 模块刚刚加载

    await expect(handleMachineOfflineSessions('m1', REASON)).resolves.toBe(0);
    expect(SessionModel.markDisconnected).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(1);
  });

  it('GR-05: 窗口内重复触发只排一个期，结算只发生一次', async () => {
    machineWithLastHeartbeat(10_000);
    await handleMachineOfflineSessions('m1', REASON);
    await handleMachineOfflineSessions('m1', REASON);

    expect(vi.getTimerCount()).toBe(1);
    await vi.advanceTimersByTimeAsync(RECONNECT_GRACE_MS);
    expect(SessionModel.markDisconnected).toHaveBeenCalledTimes(1);
  });

  it('GR-06: force 跳过窗口立即结算', async () => {
    machineWithLastHeartbeat(10_000);

    await expect(handleMachineOfflineSessions('m1', REASON, { force: true })).resolves.toBe(1);
    expect(vi.getTimerCount()).toBe(0);
  });
});
