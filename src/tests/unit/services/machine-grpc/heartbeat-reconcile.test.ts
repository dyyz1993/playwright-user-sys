/**
 * ConnectionMessageHandler 心跳对账 / closed 分支终态守卫 单元测试
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { SessionStatus, WebhookEventType } from '@shared/types/index.js';

const mockMachineFindById = vi.fn();
const mockMachineUpdate = vi.fn().mockResolvedValue(undefined);
const mockMachineDecrement = vi.fn().mockResolvedValue(undefined);
const mockSessionFindById = vi.fn();
const mockSessionUpdate = vi.fn().mockResolvedValue(undefined);
const mockMarkDisconnected = vi.fn().mockResolvedValue(undefined);
const mockMarkExpired = vi.fn();
const mockMarkReclaimedAfterDisconnect = vi.fn();
const mockReconcileMachineSessions = vi.fn().mockResolvedValue(0);
const mockCreateWebhookEvent = vi.fn().mockResolvedValue(undefined);
const mockUpdateMachineStatus = vi.fn();

vi.mock('../../../../models/machine.model.js', () => ({
  MachineModel: {
    findById: mockMachineFindById,
    update: mockMachineUpdate,
    decrementInstanceCount: mockMachineDecrement,
    // 按心跳校正实例数（按负载调度分支引入），与对账无关
    syncInstanceCount: vi.fn().mockResolvedValue(false),
  },
}));

vi.mock('../../../../models/session/index.js', () => ({
  SessionModel: {
    findById: mockSessionFindById,
    update: mockSessionUpdate,
    markDisconnected: mockMarkDisconnected,
    markExpired: mockMarkExpired,
    markReclaimedAfterDisconnect: mockMarkReclaimedAfterDisconnect,
  },
}));

vi.mock('../../../../models/user.model.js', () => ({
  UserModel: { findById: vi.fn() },
}));

vi.mock('../../../../utils/webhook.js', () => ({
  createWebhookEvent: mockCreateWebhookEvent,
}));

// touchMachineHeartbeat（心跳先写内存，防数据库卡顿误判离线）与对账无关，给个空实现，
// 避免 handleHeartbeat 在走到对账之前就抛错
vi.mock('../../../../services/memory-store.service.js', () => ({
  memoryStore: { updateMachineStatus: mockUpdateMachineStatus, touchMachineHeartbeat: vi.fn().mockReturnValue(true) },
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const mockHandleHeartbeatOverload = vi.fn();
vi.mock('../../../../services/session-reclaim.service.js', () => ({
  handleHeartbeatOverload: mockHandleHeartbeatOverload,
}));

// 只替换对账；settleExpiredSession（closed 分支按过期结算）用真实实现
vi.mock('../../../../services/session-timeout.service.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../../services/session-timeout.service.js')>();
  return { ...actual, reconcileMachineSessions: mockReconcileMachineSessions };
});

describe('ConnectionMessageHandler - heartbeat reconcile', () => {
  let ConnectionMessageHandler: new (
    _commands: unknown
  ) => import('../../../../services/machine-grpc/connection-message-handler.js').ConnectionMessageHandler;
  let sendCloseBrowserCommand: ReturnType<typeof vi.fn>;
  let handler: { handle(_machineId: string, _message: unknown): Promise<void> };

  function webhookTypes(): string[] {
    return mockCreateWebhookEvent.mock.calls.map((c) => c[1] as string);
  }

  beforeEach(async () => {
    vi.clearAllMocks();
    mockMachineUpdate.mockResolvedValue(undefined);
    mockMachineDecrement.mockResolvedValue(undefined);
    mockSessionUpdate.mockResolvedValue(undefined);
    mockMarkDisconnected.mockResolvedValue(undefined);
    mockMarkExpired.mockResolvedValue({ id: 'sess-1', status: SessionStatus.EXPIRED, duration: 60 });
    mockMarkReclaimedAfterDisconnect.mockResolvedValue(null);
    mockReconcileMachineSessions.mockResolvedValue(0);
    mockCreateWebhookEvent.mockResolvedValue(undefined);
    mockHandleHeartbeatOverload.mockReset();
    mockHandleHeartbeatOverload.mockResolvedValue(undefined);
    mockMachineFindById.mockResolvedValue({
      id: 'machine-1',
      hostname: 'h1',
      ip: '127.0.0.1',
      grpcPort: 50052,
      proxyPort: 8082,
      maxInstances: 10,
    });

    const mod = await import('../../../../services/machine-grpc/connection-message-handler.js');
    ConnectionMessageHandler = mod.ConnectionMessageHandler;
    sendCloseBrowserCommand = vi.fn();
    handler = new ConnectionMessageHandler({ sendCloseBrowserCommand } as unknown as Record<string, unknown>);
  });

  it('HR-01: 心跳到达后用 (machineId, heartbeat) 触发对账', async () => {
    const heartbeat = { timestamp: 1, cpu_usage: 10, memory_usage: 20, active_sessions: 1, active_session_ids: ['s1'] };

    await handler.handle('machine-1', { heartbeat });

    expect(mockReconcileMachineSessions).toHaveBeenCalledTimes(1);
    expect(mockReconcileMachineSessions).toHaveBeenCalledWith('machine-1', heartbeat);
    // 对账是追加步骤，不影响原有心跳处理。
    // 实例数不再随指标无条件覆盖（会抹掉启动中会话的预留），改为落库后用机器上报值单独校正
    expect(mockMachineUpdate).toHaveBeenCalledWith(
      'machine-1',
      expect.objectContaining({ cpuUsage: 10, memoryUsage: 20, status: 'online' })
    );
    const { MachineModel } = await import('../../../../models/machine.model.js');
    expect(MachineModel.syncInstanceCount).toHaveBeenCalledWith('machine-1', 1);
  });

  it('HR-02: 旧机器端心跳（不带 active_session_ids）原样透传给对账，且不触发任何会话结算', async () => {
    const heartbeat = { timestamp: 1, cpu_usage: 10, memory_usage: 20, active_sessions: 2 };

    await handler.handle('machine-1', { heartbeat });

    expect(mockReconcileMachineSessions).toHaveBeenCalledWith('machine-1', heartbeat);
    expect('active_session_ids' in mockReconcileMachineSessions.mock.calls[0][1]).toBe(false);
    // closed 分支不会被心跳触发：没有任何结算与实例计数变动
    expect(mockMarkDisconnected).not.toHaveBeenCalled();
    expect(mockMachineDecrement).not.toHaveBeenCalled();
  });

  it('HR-03: 对账抛错只记 error 日志，心跳处理不中断', async () => {
    const logger = (await import('@shared/utils/logger.js')).logger;
    mockReconcileMachineSessions.mockRejectedValueOnce(new Error('reconcile failed'));

    await expect(
      handler.handle('machine-1', { heartbeat: { timestamp: 1, cpu_usage: 10, memory_usage: 20, active_sessions: 0 } })
    ).resolves.toBeUndefined();

    expect(mockMachineUpdate).toHaveBeenCalledTimes(1);
    expect(logger.error).toHaveBeenCalledWith('心跳对账失败 (machine-1):', expect.any(Error));
  });

  describe('心跳触发回收（issue #100）', () => {
    const overloaded = { timestamp: 1, cpu_usage: 96, memory_usage: 20, active_sessions: 2 };

    it('HR-09: 指标落库、对账、实例数校正之后调用 handleHeartbeatOverload(machineId, heartbeat)', async () => {
      const order: string[] = [];
      const { MachineModel } = await import('../../../../models/machine.model.js');
      vi.mocked(MachineModel.syncInstanceCount).mockImplementation(async () => {
        order.push('syncInstanceCount');
        return false;
      });
      mockReconcileMachineSessions.mockImplementation(async () => {
        order.push('reconcile');
        return 0;
      });
      mockHandleHeartbeatOverload.mockImplementation(async () => {
        order.push('reclaim');
      });

      await handler.handle('machine-1', { heartbeat: overloaded });

      expect(mockHandleHeartbeatOverload).toHaveBeenCalledWith('machine-1', overloaded);
      expect(order).toEqual(['reconcile', 'syncInstanceCount', 'reclaim']);
    });

    it('HR-10: 回收出错只记 error 日志，心跳的其它处理不受影响', async () => {
      mockHandleHeartbeatOverload.mockRejectedValue(new Error('reclaim boom'));
      const logger = (await import('@shared/utils/logger.js')).logger;

      await expect(handler.handle('machine-1', { heartbeat: overloaded })).resolves.toBeUndefined();

      expect(mockMachineUpdate).toHaveBeenCalledTimes(1);
      expect(mockReconcileMachineSessions).toHaveBeenCalledTimes(1);
      expect(logger.error).toHaveBeenCalledWith(expect.stringContaining('machine-1'), expect.any(Error));
    });
  });

  describe('closed 分支', () => {
    const session = (status: SessionStatus) => ({
      id: 'sess-1',
      user_id: 1,
      machine_id: 'machine-1',
      status,
      duration: 0,
      credits_used: 0,
      start_time: new Date(Date.now() - 60000),
    });

    it('HR-04: 会话已是 expired（管理端先行结算）时跳过：不扣费、不递减 instance_count、不发 webhook', async () => {
      mockSessionFindById.mockResolvedValue(session(SessionStatus.EXPIRED));

      await handler.handle('machine-1', { session_status: { session_id: 'sess-1', status: 'closed', duration: 60 } });

      expect(mockMarkDisconnected).not.toHaveBeenCalled();
      expect(mockMachineDecrement).not.toHaveBeenCalled();
      expect(mockCreateWebhookEvent).not.toHaveBeenCalled();
    });

    it.each([SessionStatus.DISCONNECTED, SessionStatus.ERROR, SessionStatus.COMPLETED])(
      'HR-05: 会话已是终态 %s 时同样跳过',
      async (status) => {
        mockSessionFindById.mockResolvedValue(session(status));

        await handler.handle('machine-1', { session_status: { session_id: 'sess-1', status: 'closed', duration: 60 } });

        expect(mockMarkDisconnected).not.toHaveBeenCalled();
        expect(mockMachineDecrement).not.toHaveBeenCalled();
        expect(mockCreateWebhookEvent).not.toHaveBeenCalled();
      }
    );

    it('HR-06: connected 会话收到 closed → 按断开结算；instance_count 由 markDisconnected 事务内递减，不再额外递减', async () => {
      mockSessionFindById.mockResolvedValue(session(SessionStatus.CONNECTED));

      await handler.handle('machine-1', { session_status: { session_id: 'sess-1', status: 'closed', duration: 60 } });

      expect(mockMarkDisconnected).toHaveBeenCalledWith('sess-1', 60);
      expect(mockMarkExpired).not.toHaveBeenCalled();
      expect(mockMachineDecrement).not.toHaveBeenCalled();
      expect(mockCreateWebhookEvent).toHaveBeenCalledWith(1, WebhookEventType.SESSION_DISCONNECTED, expect.any(Object));
      expect(webhookTypes()).toEqual([WebhookEventType.SESSION_DISCONNECTED]);
    });

    it('HR-07: created（从未接入）会话收到 closed → 按过期结算，只发 SESSION_EXPIRED，不递减 instance_count', async () => {
      mockSessionFindById.mockResolvedValue(session(SessionStatus.CREATED));

      await handler.handle('machine-1', { session_status: { session_id: 'sess-1', status: 'closed', duration: 60 } });

      expect(mockMarkExpired).toHaveBeenCalledWith('sess-1', 60);
      expect(mockMarkDisconnected).not.toHaveBeenCalled();
      expect(mockMachineDecrement).not.toHaveBeenCalled();
      expect(webhookTypes()).toEqual([WebhookEventType.SESSION_EXPIRED]);
      expect(mockCreateWebhookEvent).toHaveBeenCalledWith(
        1,
        WebhookEventType.SESSION_EXPIRED,
        expect.objectContaining({ session_id: 'sess-1', duration: 60 })
      );
    });

    it.each(['idle_timeout', 'resource_pressure'])(
      'HR-11: connected 会话 + reason=%s → 按过期结算（duration 0、不通知机器、带原因），不发 session.disconnected',
      async (reason) => {
        mockSessionFindById.mockResolvedValue(session(SessionStatus.CONNECTED));

        await handler.handle('machine-1', {
          session_status: { session_id: 'sess-1', status: 'closed', duration: 5, reason },
        });

        // duration 传 0：按 start_time 算墙钟时长，不用机器上报的客户端附着时长
        expect(mockMarkExpired).toHaveBeenCalledWith('sess-1', 0, reason);
        expect(mockMarkDisconnected).not.toHaveBeenCalled();
        expect(mockMachineDecrement).not.toHaveBeenCalled();
        expect(sendCloseBrowserCommand).not.toHaveBeenCalled();
        expect(webhookTypes()).toEqual([WebhookEventType.SESSION_EXPIRED]);
        expect(mockCreateWebhookEvent).toHaveBeenCalledWith(1, WebhookEventType.SESSION_EXPIRED, {
          session_id: 'sess-1',
          duration: 60,
          expired_at: expect.any(Date),
          reason,
        });
      }
    );

    it('HR-12: created（从未接入）会话 + reason=idle_timeout 同样按过期结算并带上原因', async () => {
      mockSessionFindById.mockResolvedValue(session(SessionStatus.CREATED));

      await handler.handle('machine-1', {
        session_status: { session_id: 'sess-1', status: 'closed', duration: 5, reason: 'idle_timeout' },
      });

      expect(mockMarkExpired).toHaveBeenCalledWith('sess-1', 0, 'idle_timeout');
      expect(webhookTypes()).toEqual([WebhookEventType.SESSION_EXPIRED]);
    });

    it('HR-13: reason 是未知值（将来的机器端新增原因）→ 走原有的 markDisconnected + session.disconnected，reason 照抄进流水的 endReason', async () => {
      mockSessionFindById.mockResolvedValue(session(SessionStatus.CONNECTED));

      await handler.handle('machine-1', {
        session_status: { session_id: 'sess-1', status: 'closed', duration: 5, reason: 'some_future_reason' },
      });

      // PR-2b 评审 1-i：机器端带的 reason 一律照抄（endReason），管理端不认识也不丢
      expect(mockMarkDisconnected).toHaveBeenCalledWith('sess-1', 5, { endReason: 'some_future_reason' });
      expect(mockMarkExpired).not.toHaveBeenCalled();
      expect(webhookTypes()).toEqual([WebhookEventType.SESSION_DISCONNECTED]);
    });

    it('HR-14: 已是终态的会话 + reason=idle_timeout → 跳过，不结算、不发事件（RPC 响应和流消息两条路径不重复）', async () => {
      mockSessionFindById.mockResolvedValue(session(SessionStatus.EXPIRED));

      await handler.handle('machine-1', {
        session_status: { session_id: 'sess-1', status: 'closed', duration: 5, reason: 'idle_timeout' },
      });

      expect(mockMarkExpired).not.toHaveBeenCalled();
      expect(mockMarkDisconnected).not.toHaveBeenCalled();
      expect(mockMachineDecrement).not.toHaveBeenCalled();
      expect(mockCreateWebhookEvent).not.toHaveBeenCalled();
    });

    it.each(['idle_timeout', 'resource_pressure'])(
      'HR-15: 会话已是 disconnected（关浏览器时客户端连接先断，端到端实测）+ reason=%s → 改记为过期并补发 session.expired，不重复结算',
      async (reason) => {
        mockSessionFindById.mockResolvedValue(session(SessionStatus.DISCONNECTED));
        mockMarkReclaimedAfterDisconnect.mockResolvedValue({
          id: 'sess-1',
          status: SessionStatus.EXPIRED,
          duration: 40,
        });

        await handler.handle('machine-1', {
          session_status: { session_id: 'sess-1', status: 'closed', duration: 5, reason },
        });

        expect(mockMarkReclaimedAfterDisconnect).toHaveBeenCalledWith('sess-1', reason);
        // 断开那一步已经结算过：不能再走 markExpired / markDisconnected，也不能再动实例计数
        expect(mockMarkExpired).not.toHaveBeenCalled();
        expect(mockMarkDisconnected).not.toHaveBeenCalled();
        expect(mockMachineDecrement).not.toHaveBeenCalled();
        expect(webhookTypes()).toEqual([WebhookEventType.SESSION_EXPIRED]);
        expect(mockCreateWebhookEvent).toHaveBeenCalledWith(1, WebhookEventType.SESSION_EXPIRED, {
          session_id: 'sess-1',
          duration: 40,
          expired_at: expect.any(Date),
          reason,
        });
      }
    );

    it('HR-16: disconnected + reason，但改记时行已被别的流程改走（返回 null）→ 不发事件', async () => {
      mockSessionFindById.mockResolvedValue(session(SessionStatus.DISCONNECTED));
      mockMarkReclaimedAfterDisconnect.mockResolvedValue(null);

      await handler.handle('machine-1', {
        session_status: { session_id: 'sess-1', status: 'closed', duration: 5, reason: 'idle_timeout' },
      });

      expect(mockCreateWebhookEvent).not.toHaveBeenCalled();
      expect(mockMarkExpired).not.toHaveBeenCalled();
    });

    it.each([SessionStatus.ERROR, SessionStatus.COMPLETED])(
      'HR-17: 终态 %s + reason=idle_timeout → 仍跳过（只有 disconnected 才改记）',
      async (status) => {
        mockSessionFindById.mockResolvedValue(session(status));

        await handler.handle('machine-1', {
          session_status: { session_id: 'sess-1', status: 'closed', duration: 5, reason: 'idle_timeout' },
        });

        expect(mockMarkReclaimedAfterDisconnect).not.toHaveBeenCalled();
        expect(mockMarkExpired).not.toHaveBeenCalled();
        expect(mockCreateWebhookEvent).not.toHaveBeenCalled();
      }
    );

    it('HR-18: disconnected + 不带 reason 的 closed → 跳过，不改记', async () => {
      mockSessionFindById.mockResolvedValue(session(SessionStatus.DISCONNECTED));

      await handler.handle('machine-1', { session_status: { session_id: 'sess-1', status: 'closed', duration: 60 } });

      expect(mockMarkReclaimedAfterDisconnect).not.toHaveBeenCalled();
      expect(mockCreateWebhookEvent).not.toHaveBeenCalled();
    });

    it('HR-08: created 会话收到 closed 时不通知机器再关一次浏览器', async () => {
      mockSessionFindById.mockResolvedValue(session(SessionStatus.CREATED));

      await handler.handle('machine-1', { session_status: { session_id: 'sess-1', status: 'closed', duration: 60 } });

      expect(sendCloseBrowserCommand).not.toHaveBeenCalled();
    });
  });
});
