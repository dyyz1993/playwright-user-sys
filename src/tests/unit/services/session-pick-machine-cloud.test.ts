/**
 * pickMachineForNewSession 两趟选机器用例（云端浏览器池化调度）
 *
 * 第一趟在主力 + 扩容里找（backend 按放置意图限定）→ 回收空闲会话再找一次 →
 * 第二趟兜底 → NoCapacityError。验证传给 findAvailable 的 backend / tiers、调用次数与报错文案。
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { NoCapacityError } from '../../../services/session.service.js';

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

vi.mock('../../../config/database.js', () => {
  const chain = {
    whereIn: vi.fn().mockReturnThis(),
    where: vi.fn().mockReturnThis(),
    count: vi.fn().mockReturnThis(),
    first: vi.fn(async () => ({ count: 1 })),
  };
  const db = Object.assign(
    vi.fn(() => chain),
    {
      transaction: vi.fn(),
      fn: { now: vi.fn() },
      raw: vi.fn(),
    }
  );
  return { db };
});

// 会话亲和与本用例无关：一律关掉
vi.mock('../../../services/session-affinity.service.js', () => ({
  needsLoginStateAffinity: vi.fn(() => false),
  findLoginStateHomeMachineId: vi.fn(),
}));

vi.mock('../../../services/machine-grpc/index.js', () => ({
  connectionManager: {
    getAllConnectedMachines: vi.fn(() => ['machine-a', 'gateway-1']),
  },
}));

// 回收空闲会话：默认回收不到，个别用例覆盖
const reclaimMock = vi.hoisted(() => ({ result: [] as string[] }));

vi.mock('../../../services/session-reclaim.service.js', () => ({
  reclaimIdleSessionForCapacity: vi.fn(async () => reclaimMock.result),
}));

vi.mock('../../../config/env.js', async (importOriginal) => {
  const actual = (await importOriginal()) as { env: Record<string, unknown> };
  return {
    env: {
      ...actual.env,
      SESSION_AFFINITY: 'false',
      MACHINE_RECLAIM_IDLE_UNDER_PRESSURE: 'true',
    },
  };
});

// MachineModel.findAvailable 由用例逐个编排（默认全 null：三趟都找不到）
const findAvailableMock = vi.hoisted(() => vi.fn());

vi.mock('../../../models/machine.model.js', () => ({
  MachineModel: { findAvailable: findAvailableMock },
}));

const LOCAL_MACHINE = {
  id: 'machine-a',
  ip: '192.0.2.10',
  backendType: 'local' as const,
  proxyPort: 8082,
};
const GATEWAY = {
  id: 'gateway-1',
  ip: '192.0.2.20',
  backendType: 'remote' as const,
  proxyPort: 8082,
};

async function importPick() {
  const module = await import('../../../services/session.service.js');
  return module.pickMachineForNewSession;
}

describe('pickMachineForNewSession - 两趟选机器', () => {
  const options = {};

  beforeEach(() => {
    vi.clearAllMocks();
    reclaimMock.result = [];
    findAvailableMock.mockResolvedValue(null);
  });

  it('第一趟主力+扩容就有机器：只调一次 findAvailable，backend 按放置意图', async () => {
    findAvailableMock.mockResolvedValueOnce(LOCAL_MACHINE);
    const pick = await importPick();

    const machine = await pick(1, options, 'local', false);

    expect(machine.id).toBe('machine-a');
    expect(findAvailableMock).toHaveBeenCalledTimes(1);
    expect(findAvailableMock).toHaveBeenCalledWith({
      preferMachineId: undefined,
      backend: 'local',
      tiers: ['primary', 'overflow'],
    });
  });

  it('开了云端的账号 placement=any：第一趟带 backend any', async () => {
    findAvailableMock.mockResolvedValueOnce(LOCAL_MACHINE);
    const pick = await importPick();

    await pick(1, options, 'any', true);

    expect(findAvailableMock).toHaveBeenCalledWith({
      preferMachineId: undefined,
      backend: 'any',
      tiers: ['primary', 'overflow'],
    });
  });

  it('placement=remote：第一趟只找云端机器', async () => {
    findAvailableMock.mockResolvedValueOnce(GATEWAY);
    const pick = await importPick();

    const machine = await pick(1, options, 'remote', true);

    expect(machine.id).toBe('gateway-1');
    expect(findAvailableMock).toHaveBeenCalledWith({
      preferMachineId: undefined,
      backend: 'remote',
      tiers: ['primary', 'overflow'],
    });
  });

  it('第一趟空、回收不到 → 第二趟兜底档；第一趟返回空才会走第二趟', async () => {
    const pick = await importPick();

    // 两趟都找不到：NoCapacityError，且兜底那一趟确实发出去了
    await expect(pick(1, options, 'local', false)).rejects.toThrow(NoCapacityError);
    expect(findAvailableMock).toHaveBeenCalledTimes(2);
    expect(findAvailableMock).toHaveBeenNthCalledWith(1, {
      preferMachineId: undefined,
      backend: 'local',
      tiers: ['primary', 'overflow'],
    });
    expect(findAvailableMock).toHaveBeenNthCalledWith(2, {
      preferMachineId: undefined,
      backend: 'local',
      tiers: ['fallback'],
    });
  });

  it('回收到了空闲会话：第一趟选项重找一次，仍没有才走兜底', async () => {
    reclaimMock.result = ['session-1'];
    const pick = await importPick();

    await expect(pick(1, options, 'local', false)).rejects.toThrow(NoCapacityError);

    expect(findAvailableMock).toHaveBeenCalledTimes(3);
    expect(findAvailableMock).toHaveBeenNthCalledWith(1, expect.objectContaining({ tiers: ['primary', 'overflow'] }));
    expect(findAvailableMock).toHaveBeenNthCalledWith(2, expect.objectContaining({ tiers: ['primary', 'overflow'] }));
    expect(findAvailableMock).toHaveBeenNthCalledWith(3, expect.objectContaining({ tiers: ['fallback'] }));
  });

  it('没开云端的账号、存在云端机器：报错文案补「该账号未开通云端浏览器」', async () => {
    const pick = await importPick();

    await expect(pick(1, options, 'local', false)).rejects.toThrow('该账号未开通云端浏览器');
  });

  it('没开云端的账号、不存在云端机器：报错文案不带提示', async () => {
    // 让「确实存在云端机器」的探查查不到东西：本次 first() 返回 count 0
    const dbModule = await import('../../../config/database.js');
    const dbFn = dbModule.db as unknown as () => { first: (v?: unknown) => Promise<unknown> };
    const chain = dbFn();
    (chain.first as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ count: 0 });

    const pick = await importPick();
    await expect(pick(1, options, 'local', false)).rejects.toThrow(/所有机器并发已满(?!.*未开通)/);
  });

  it('开了云端的账号找不到任何机器：文案不带「未开通」提示', async () => {
    const pick = await importPick();

    await expect(pick(1, options, 'any', true)).rejects.toThrow(/所有机器并发已满(?!.*未开通)/);
  });

  it('placement=remote 且兜底也没有：文案说明云端并发已满', async () => {
    const pick = await importPick();

    await expect(pick(1, options, 'remote', true)).rejects.toThrow('云端浏览器并发已满');
  });
});
