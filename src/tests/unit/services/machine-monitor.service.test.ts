import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../models/machine.model.js', () => ({
  MachineModel: {
    update: vi.fn(),
    findByStatus: vi.fn(),
    deleteOldMachines: vi.fn(),
    decrementInstanceCount: vi.fn(),
  },
}));

vi.mock('../../../services/machine-offline.service.js', () => ({
  handleMachineOfflineSessions: vi.fn().mockResolvedValue(0),
}));

vi.mock('../../../models/user.model.js', () => ({
  UserModel: {
    deductCredits: vi.fn(),
  },
}));

vi.mock('../../../utils/webhook.js', () => ({
  createWebhookEvent: vi.fn(),
}));

vi.mock('../../../shared/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    debug: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
  },
}));

vi.mock('../../../services/machine-grpc/index.js', () => ({
  connectionManager: {
    getAllConnectedMachines: vi.fn().mockReturnValue([]),
    getActiveConnections: vi.fn().mockReturnValue([]),
    sendHeartbeatRequestsToAll: vi.fn(),
  },
}));

vi.mock('../../../services/memory-store.service.js', () => ({
  memoryStore: {
    getAllMachines: vi.fn().mockReturnValue([]),
    getAllSessions: vi.fn().mockReturnValue([]),
    markMachineOffline: vi.fn(),
    updateSessionStatus: vi.fn(),
    getSession: vi.fn().mockReturnValue(undefined),
    loadInitialData: vi.fn(),
    cleanupOldSessions: vi.fn(),
    getOnlineMachines: vi.fn().mockReturnValue([]),
  },
}));

describe('MachineMonitorService', () => {
  let MachineModel: ReturnType<typeof vi.fn>;
  let UserModel: ReturnType<typeof vi.fn>;
  let memoryStore: ReturnType<typeof vi.fn>;
  let connectionManager: ReturnType<typeof vi.fn>;
  let logger: ReturnType<typeof vi.fn>;
  let handleMachineOfflineSessions: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();

    const machineModule = await import('../../../models/machine.model.js');
    MachineModel = machineModule.MachineModel;

    const userModule = await import('../../../models/user.model.js');
    UserModel = userModule.UserModel;

    const memoryModule = await import('../../../services/memory-store.service.js');
    memoryStore = memoryModule.memoryStore;

    const grpcModule = await import('../../../services/machine-grpc/index.js');
    connectionManager = grpcModule.connectionManager;

    const loggerModule = await import('../../../shared/utils/logger.js');
    logger = loggerModule.logger;

    const offlineModule = await import('../../../services/machine-offline.service.js');
    handleMachineOfflineSessions = offlineModule.handleMachineOfflineSessions;
  });

  describe('checkMachineStatus', () => {
    it('心跳超时应该标记机器离线', async () => {
      const oldHeartbeat = new Date(Date.now() - 60000);
      const mockMachines = [
        {
          machine_id: 'm1',
          online: true,
          last_heartbeat: oldHeartbeat,
        },
      ];

      vi.mocked(memoryStore.getAllMachines).mockReturnValue(mockMachines);
      vi.mocked(MachineModel.update).mockResolvedValue(undefined);

      const { checkMachineStatus } = await import('../../../services/machine-monitor.service.js');

      await checkMachineStatus();

      expect(memoryStore.markMachineOffline).toHaveBeenCalledWith('m1');
      expect(MachineModel.update).toHaveBeenCalledWith('m1', { status: 'offline' });
    });

    it('心跳超时应该通过统一函数结算会话，且不再额外扣点 / 递减实例数', async () => {
      const mockMachines = [
        {
          machine_id: 'm1',
          online: true,
          last_heartbeat: new Date(Date.now() - 60000),
        },
      ];

      vi.mocked(memoryStore.getAllMachines).mockReturnValue(mockMachines);
      vi.mocked(MachineModel.update).mockResolvedValue(undefined);

      const { checkMachineStatus } = await import('../../../services/machine-monitor.service.js');

      await checkMachineStatus();

      expect(handleMachineOfflineSessions).toHaveBeenCalledTimes(1);
      expect(handleMachineOfflineSessions).toHaveBeenCalledWith('m1', '机器离线：心跳超时');
      // 结算顺序：先标离线，再处理会话
      expect(MachineModel.update.mock.invocationCallOrder[0]).toBeLessThan(
        vi.mocked(handleMachineOfflineSessions).mock.invocationCallOrder[0]
      );
      // 不该发生的事：不再走旧的 markError + deductCredits，也不重复递减实例数
      expect(UserModel.deductCredits).not.toHaveBeenCalled();
      expect(MachineModel.decrementInstanceCount).not.toHaveBeenCalled();
      expect(memoryStore.updateSessionStatus).not.toHaveBeenCalled();
    });

    it('心跳正常但未超时的机器不应触发会话结算', async () => {
      const mockMachines = [
        {
          machine_id: 'm1',
          online: true,
          last_heartbeat: new Date(Date.now() - 5000),
        },
      ];
      vi.mocked(memoryStore.getAllMachines).mockReturnValue(mockMachines);

      const { checkMachineStatus } = await import('../../../services/machine-monitor.service.js');

      await checkMachineStatus();

      expect(handleMachineOfflineSessions).not.toHaveBeenCalled();
    });

    it('会话结算抛错不应影响状态检查完成', async () => {
      const mockMachines = [
        {
          machine_id: 'm1',
          online: true,
          last_heartbeat: new Date(Date.now() - 60000),
        },
      ];
      vi.mocked(memoryStore.getAllMachines).mockReturnValue(mockMachines);
      vi.mocked(MachineModel.update).mockResolvedValue(undefined);
      vi.mocked(handleMachineOfflineSessions).mockRejectedValue(new Error('settle failed'));

      const { checkMachineStatus } = await import('../../../services/machine-monitor.service.js');

      await expect(checkMachineStatus()).resolves.toBeUndefined();
      expect(memoryStore.markMachineOffline).toHaveBeenCalledWith('m1');
      expect(memoryStore.cleanupOldSessions).toHaveBeenCalled();
    });

    it('心跳正常的在线机器不应被标记离线', async () => {
      const recentHeartbeat = new Date(Date.now() - 5000);
      const mockMachines = [
        {
          machine_id: 'm1',
          online: true,
          last_heartbeat: recentHeartbeat,
        },
      ];

      vi.mocked(memoryStore.getAllMachines).mockReturnValue(mockMachines);

      const { checkMachineStatus } = await import('../../../services/machine-monitor.service.js');

      await checkMachineStatus();

      expect(memoryStore.markMachineOffline).not.toHaveBeenCalled();
    });

    it('已离线的机器不应被重复处理', async () => {
      const oldHeartbeat = new Date(Date.now() - 60000);
      const mockMachines = [
        {
          machine_id: 'm1',
          online: false,
          last_heartbeat: oldHeartbeat,
        },
      ];

      vi.mocked(memoryStore.getAllMachines).mockReturnValue(mockMachines);

      const { checkMachineStatus } = await import('../../../services/machine-monitor.service.js');

      await checkMachineStatus();

      expect(memoryStore.markMachineOffline).not.toHaveBeenCalled();
    });

    it('内存无数据时应该加载初始数据', async () => {
      vi.mocked(memoryStore.getAllMachines).mockReturnValueOnce([]).mockReturnValueOnce([]);

      const { checkMachineStatus } = await import('../../../services/machine-monitor.service.js');

      await checkMachineStatus();

      expect(memoryStore.loadInitialData).toHaveBeenCalled();
    });

    it('应该清理过期会话', async () => {
      vi.mocked(memoryStore.getAllMachines).mockReturnValue([]);

      const { checkMachineStatus } = await import('../../../services/machine-monitor.service.js');

      await checkMachineStatus();

      expect(memoryStore.cleanupOldSessions).toHaveBeenCalled();
    });

    it('检查异常不应抛出错误', async () => {
      vi.mocked(memoryStore.getAllMachines).mockImplementation(() => {
        throw new Error('unexpected');
      });

      const { checkMachineStatus } = await import('../../../services/machine-monitor.service.js');

      await expect(checkMachineStatus()).resolves.toBeUndefined();
    });
  });

  describe('forceCheckAllMachines', () => {
    it('应该将未连接的在线机器标记为离线', async () => {
      vi.mocked(MachineModel.findByStatus).mockResolvedValue({
        items: [{ id: 'm1' }, { id: 'm2' }],
      });
      vi.mocked(connectionManager.getAllConnectedMachines).mockReturnValue(['m2']);
      vi.mocked(MachineModel.update).mockResolvedValue(undefined);

      const { forceCheckAllMachines } = await import('../../../services/machine-monitor.service.js');

      await forceCheckAllMachines();

      expect(MachineModel.update).toHaveBeenCalledWith('m1', { status: 'offline' });
      expect(memoryStore.markMachineOffline).toHaveBeenCalledWith('m1');
      // 未连接的在线机器：通过统一函数结算，只处理未连接的那台
      expect(handleMachineOfflineSessions).toHaveBeenCalledTimes(1);
      expect(handleMachineOfflineSessions).toHaveBeenCalledWith('m1', '机器离线：连接不存在');
      expect(UserModel.deductCredits).not.toHaveBeenCalled();
      expect(MachineModel.decrementInstanceCount).not.toHaveBeenCalled();
    });

    it('所有机器都已连接时不应该更新', async () => {
      vi.mocked(MachineModel.findByStatus).mockResolvedValue({
        items: [{ id: 'm1' }],
      });
      vi.mocked(connectionManager.getAllConnectedMachines).mockReturnValue(['m1']);

      const { forceCheckAllMachines } = await import('../../../services/machine-monitor.service.js');

      await forceCheckAllMachines();

      expect(MachineModel.update).not.toHaveBeenCalled();
      expect(handleMachineOfflineSessions).not.toHaveBeenCalled();
    });

    it('一台机器处理出错不应中断其余机器的离线结算', async () => {
      vi.mocked(MachineModel.findByStatus).mockResolvedValue({
        items: [{ id: 'm1' }, { id: 'm2' }],
      });
      vi.mocked(connectionManager.getAllConnectedMachines).mockReturnValue([]);
      vi.mocked(MachineModel.update).mockRejectedValueOnce(new Error('db error')).mockResolvedValue(undefined);

      const { forceCheckAllMachines } = await import('../../../services/machine-monitor.service.js');

      await expect(forceCheckAllMachines()).resolves.toBeUndefined();

      // m1 标记离线失败只记日志，m2 仍然被标记离线并结算
      expect(MachineModel.update).toHaveBeenCalledWith('m2', { status: 'offline' });
      expect(memoryStore.markMachineOffline).toHaveBeenCalledWith('m2');
      expect(handleMachineOfflineSessions).toHaveBeenCalledTimes(1);
      expect(handleMachineOfflineSessions).toHaveBeenCalledWith('m2', '机器离线：连接不存在');
      expect(logger.error).toHaveBeenCalled();
    });

    it('检查异常不应抛出错误', async () => {
      vi.mocked(MachineModel.findByStatus).mockRejectedValue(new Error('db error'));

      const { forceCheckAllMachines } = await import('../../../services/machine-monitor.service.js');

      await expect(forceCheckAllMachines()).resolves.toBeUndefined();
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe('cleanupOldMachines', () => {
    it('应该删除超过阈值的离线机器', async () => {
      vi.mocked(MachineModel.deleteOldMachines).mockResolvedValue(3);

      const { cleanupOldMachines } = await import('../../../services/machine-monitor.service.js');

      await cleanupOldMachines(30);

      expect(MachineModel.deleteOldMachines).toHaveBeenCalledWith(expect.any(Date));
    });

    it('使用默认阈值30天', async () => {
      vi.mocked(MachineModel.deleteOldMachines).mockResolvedValue(0);

      const { cleanupOldMachines } = await import('../../../services/machine-monitor.service.js');

      await cleanupOldMachines();

      const calledDate = MachineModel.deleteOldMachines.mock.calls[0][0] as Date;
      const daysDiff = Math.round((Date.now() - calledDate.getTime()) / (1000 * 60 * 60 * 24));
      expect(daysDiff).toBe(30);
    });

    it('清理异常不应抛出错误', async () => {
      vi.mocked(MachineModel.deleteOldMachines).mockRejectedValue(new Error('db error'));

      const { cleanupOldMachines } = await import('../../../services/machine-monitor.service.js');

      await expect(cleanupOldMachines()).resolves.toBeUndefined();
      expect(logger.error).toHaveBeenCalled();
    });
  });

  describe('startMachineMonitor', () => {
    it('应该返回定时器ID', async () => {
      const { startMachineMonitor } = await import('../../../services/machine-monitor.service.js');

      const timerId = await startMachineMonitor(60000);

      expect(timerId).toBeDefined();
      expect(typeof timerId).toBe('object');

      clearInterval(timerId);
    });

    describe('定时器触发条件（按 tick 计数）', () => {
      it('每 10 次定时器触发执行一次强制检查', async () => {
        const setIntervalSpy = vi.spyOn(globalThis, 'setInterval');
        const { startMachineMonitor } = await import('../../../services/machine-monitor.service.js');

        const timerId = await startMachineMonitor(30000);
        // 启动时的立即检查不计入 tick
        vi.mocked(MachineModel.findByStatus).mockClear();
        expect(vi.mocked(MachineModel.findByStatus)).not.toHaveBeenCalled();

        const tick = setIntervalSpy.mock.calls[0][0] as () => void;

        for (let i = 0; i < 9; i++) {
          tick();
        }
        expect(MachineModel.findByStatus).not.toHaveBeenCalled();

        // 第 10 次 tick 触发一次
        tick();
        await vi.waitFor(() => {
          expect(MachineModel.findByStatus).toHaveBeenCalledTimes(1);
        });

        // 之后 9 次不再触发
        for (let i = 0; i < 9; i++) {
          tick();
        }
        expect(MachineModel.findByStatus).toHaveBeenCalledTimes(1);

        clearInterval(timerId);
        setIntervalSpy.mockRestore();
      });
    });

    it('应该加载初始数据并执行检查', async () => {
      vi.mocked(memoryStore.loadInitialData).mockResolvedValue(undefined);

      const { startMachineMonitor } = await import('../../../services/machine-monitor.service.js');

      const timerId = await startMachineMonitor(60000);

      expect(memoryStore.loadInitialData).toHaveBeenCalled();

      clearInterval(timerId);
    });
  });

  describe('stopMachineMonitor', () => {
    it('应该清除定时器', async () => {
      const { stopMachineMonitor } = await import('../../../services/machine-monitor.service.js');

      const mockTimer = setTimeout(() => {}, 10000);
      stopMachineMonitor(mockTimer);

      expect(logger.debug).toHaveBeenCalledWith('机器监控服务已停止');

      clearTimeout(mockTimer);
    });

    it('空定时器不应报错', async () => {
      const { stopMachineMonitor } = await import('../../../services/machine-monitor.service.js');

      stopMachineMonitor(null as unknown as Record<string, unknown>);

      expect(logger.debug).not.toHaveBeenCalled();
    });
  });
});
