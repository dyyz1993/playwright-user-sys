/**
 * 管理接口的云端字段用例（云端浏览器池化调度）
 *
 * - 改机器档位：走「更新机器配置」审计日志，details 里带改前改后的档位
 * - 改用户 allowCloud：落库 0/1，走「更新用户」审计日志
 * - 路由 schema：非法档位 / 非布尔 allowCloud 被 400 拦下（路由层 zod 直接断言）
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';

vi.mock('../../../models/machine.model.js', () => ({
  MachineModel: {
    getAll: vi.fn().mockResolvedValue([]),
    register: vi.fn(),
    findById: vi.fn(),
    update: vi.fn(),
    getDetailById: vi.fn(),
    healthCheck: vi.fn(),
    batchHealthCheck: vi.fn(),
    decrementInstanceCount: vi.fn().mockResolvedValue(1),
  },
}));

vi.mock('../../../models/operation-log.model.js', () => ({
  OperationLogModel: {
    create: vi.fn().mockResolvedValue({}),
  },
}));

vi.mock('../../../services/machine-grpc/index.js', () => ({
  connectionManager: { isConnected: vi.fn(), sendRestartCommand: vi.fn() },
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// user.service.updateUser 的 db.transaction：trx 是「表名 → 链式 stub」的函数，捕获 update 的内容
const trxStubs = vi.hoisted(() => {
  const makeChain = () => ({
    where: vi.fn().mockReturnThis(),
    first: vi.fn(async () => ({ id: 7, username: 'user-x', allow_cloud: 0 })),
    update: vi.fn().mockResolvedValue(1),
    insert: vi.fn().mockResolvedValue(1),
    increment: vi.fn().mockResolvedValue(1),
  });
  const users = makeChain();
  const operationLogs = makeChain();
  const transaction = vi.fn(async (callback: (trx: unknown) => Promise<unknown>) =>
    callback((name: string) => {
      if (name === 'operation_logs') return operationLogs;
      return users;
    })
  );
  return { users, operationLogs, transaction };
});

vi.mock('../../../config/database.js', () => ({
  db: Object.assign(
    vi.fn(() => trxStubs.users),
    { transaction: trxStubs.transaction, fn: { now: vi.fn() }, raw: vi.fn() }
  ),
}));

describe('管理接口的云端字段（改档位 / 改开关 + 审计）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('改档位：MachineModel.update 带 schedulingTier，审计日志 details 有改前改后', async () => {
    const machineModule = await import('../../../models/machine.model.js');
    vi.mocked(machineModule.MachineModel.findById).mockResolvedValue({
      id: 'gateway-1',
      schedulingTier: 'fallback',
    } as never);
    vi.mocked(machineModule.MachineModel.update).mockResolvedValue({
      id: 'gateway-1',
      schedulingTier: 'overflow',
    } as never);
    const logModule = await import('../../../models/operation-log.model.js');

    const service = await import('../../../services/admin-machine.service.js');
    await service.updateMachineConfig('gateway-1', { schedulingTier: 'overflow' }, 1);

    expect(machineModule.MachineModel.update).toHaveBeenCalledWith('gateway-1', { schedulingTier: 'overflow' });
    expect(logModule.OperationLogModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        admin_id: 1,
        action: '更新机器配置',
        details: expect.objectContaining({
          schedulingTier: { before: 'fallback', after: 'overflow', changed: true },
        }),
      })
    );
  });

  it('没改档位时审计 details 标记 changed=false', async () => {
    const machineModule = await import('../../../models/machine.model.js');
    vi.mocked(machineModule.MachineModel.findById).mockResolvedValue({
      id: 'machine-a',
      schedulingTier: 'primary',
    } as never);
    vi.mocked(machineModule.MachineModel.update).mockResolvedValue({
      id: 'machine-a',
      schedulingTier: 'primary',
    } as never);
    const logModule = await import('../../../models/operation-log.model.js');

    const service = await import('../../../services/admin-machine.service.js');
    await service.updateMachineConfig('machine-a', { hostname: 'new-name' }, 1);

    expect(machineModule.MachineModel.update).toHaveBeenCalledWith('machine-a', { hostname: 'new-name' });
    expect(logModule.OperationLogModel.create).toHaveBeenCalledWith(
      expect.objectContaining({
        details: expect.objectContaining({
          schedulingTier: { before: 'primary', after: 'primary', changed: false },
        }),
      })
    );
  });

  it('改用户 allowCloud=true：落库 allow_cloud=1，审计日志（更新用户）带上改动', async () => {
    const service = await import('../../../services/user.service.js');
    await service.updateUser(7, { allowCloud: true }, 1);

    expect(trxStubs.users.update).toHaveBeenCalledWith(
      expect.objectContaining({ allow_cloud: 1, updated_at: expect.any(Date) })
    );
    const logCall = vi.mocked(trxStubs.operationLogs.insert).mock.calls[0][0] as { details: string };
    expect(JSON.parse(logCall.details)).toMatchObject({ allow_cloud: 1 });
  });

  it('改用户 allowCloud=false：落库 allow_cloud=0', async () => {
    const service = await import('../../../services/user.service.js');
    await service.updateUser(7, { allowCloud: false }, 1);

    expect(trxStubs.users.update).toHaveBeenCalledWith(expect.objectContaining({ allow_cloud: 0 }));
  });

  it('路由 schema：非法档位被拒（路由回 400 的同一份校验）', async () => {
    const { updateMachineBodySchema } = await import('../../../schemas/admin-machine.schema.js');

    expect(updateMachineBodySchema.safeParse({ schedulingTier: 'wrong' }).success).toBe(false);
    expect(updateMachineBodySchema.safeParse({ schedulingTier: 'fallback' }).success).toBe(true);
  });

  it('路由 schema：allowCloud 非布尔被拒', async () => {
    const { adminUpdateUserInputSchema } = await import('../../../schemas/admin.schema.js');

    expect(adminUpdateUserInputSchema.safeParse({ allowCloud: 'yes' }).success).toBe(false);
    expect(adminUpdateUserInputSchema.safeParse({ allowCloud: true }).success).toBe(true);
    // 不传不修改
    expect(adminUpdateUserInputSchema.safeParse({}).success).toBe(true);
  });
});
