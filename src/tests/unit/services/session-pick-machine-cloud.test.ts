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
    whereRaw: vi.fn().mockReturnThis(),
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

// MachineModel.findAvailable 由用例逐个编排（默认全 null：三趟都找不到）。
// 错误类保留真实实现：session.service 按 instanceof 判断「主力+扩容全部熔断/过载」后走兜底趟
const findAvailableMock = vi.hoisted(() => vi.fn());

vi.mock('../../../models/machine.model.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../models/machine.model.js')>();
  return {
    ...actual,
    MachineModel: { ...actual.MachineModel, findAvailable: findAvailableMock },
  };
});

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

    await expect(pick(1, options, 'local', false)).rejects.toThrow('本账号未开通云端浏览器');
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

  // ---- 主力 + 扩容「全部熔断 / 全部过载」也要能走到兜底档（设计 §3.2：都不行含全部熔断） ----

  /** 第一趟（tiers 含 primary）抛指定错误，兜底趟（tiers 只有 fallback）按 fallbackResult 走 */
  function arrangeAllTrippedInFirstPass(firstError: Error, fallbackResult: unknown): void {
    findAvailableMock.mockImplementation(async (callOptions: { tiers?: string[] }) => {
      if (callOptions.tiers?.includes('fallback')) {
        if (fallbackResult instanceof Error) throw fallbackResult;
        return fallbackResult;
      }
      throw firstError;
    });
  }

  it('PICK-CLD-1: 主力+扩容全熔断、兜底可用 → 选兜底，第二次调用 tiers 是 [fallback]', async () => {
    const { AllMachinesTrippedError } = await import('../../../models/machine.model.js');
    arrangeAllTrippedInFirstPass(new AllMachinesTrippedError(5000), GATEWAY);
    const pick = await importPick();

    const machine = await pick(1, options, 'local', false);

    expect(machine.id).toBe('gateway-1');
    // 第一趟 1 次（熔断跳过回收），第二趟兜底 1 次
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

  it('PICK-CLD-2: 主力+扩容全熔断、兜底没有容量 → 抛的还是 AllMachinesTrippedError（不是 NoCapacityError）', async () => {
    const { AllMachinesTrippedError } = await import('../../../models/machine.model.js');
    arrangeAllTrippedInFirstPass(new AllMachinesTrippedError(5000), null);
    const pick = await importPick();

    await expect(pick(1, options, 'local', false)).rejects.toMatchObject({
      name: 'AllMachinesTrippedError',
    });
    expect(findAvailableMock).toHaveBeenCalledTimes(2);
  });

  it('PICK-CLD-3: 主力+扩容全部过载且拒绝开关开、兜底可用 → 选兜底', async () => {
    const { AllMachinesOverloadedError } = await import('../../../models/machine.model.js');
    arrangeAllTrippedInFirstPass(new AllMachinesOverloadedError(['machine-a'], { 'machine-a': 'cpu 99%' }), GATEWAY);
    const pick = await importPick();

    const machine = await pick(1, options, 'local', false);

    expect(machine.id).toBe('gateway-1');
    expect(findAvailableMock).toHaveBeenLastCalledWith(expect.objectContaining({ tiers: ['fallback'] }));
  });

  it('PICK-CLD-4: 兜底档自己也全熔断 → 抛第一趟记住的那个错误', async () => {
    const { AllMachinesTrippedError } = await import('../../../models/machine.model.js');
    const firstPassError = new AllMachinesTrippedError(12000);
    const fallbackError = new AllMachinesTrippedError(4000);
    arrangeAllTrippedInFirstPass(firstPassError, fallbackError);
    const pick = await importPick();

    try {
      await pick(1, options, 'local', false);
      expect.fail('应当抛出第一趟的错误');
    } catch (error) {
      // 是第一趟那个实例（「约 12 秒」），不是兜底趟自己的（「约 4 秒」）
      expect(error).toBe(firstPassError);
      expect((error as Error).message).not.toBe(fallbackError.message);
    }
  });
});

// ---- 评审 5：带本地专属选项的请求在本地满时，报错补一句说明（503 不变，不带 403 触发短语） ----

describe('pickMachineForNewSession - 本地专属选项的容量报错提示', () => {
  const FORCE_LOCAL_OPTIONS: Array<[string, Record<string, unknown>]> = [
    ['proxy', { proxy: 'http://192.0.2.9:8080' }],
    ['proxyBypass', { proxyBypass: 'example.com' }],
    ['sharedUserData', { sharedUserData: true }],
    ['storageStatePath', { storageStatePath: '/data/login-state.json' }],
  ];

  beforeEach(() => {
    vi.clearAllMocks();
    reclaimMock.result = [];
    findAvailableMock.mockResolvedValue(null);
  });

  it.each(FORCE_LOCAL_OPTIONS)('带 %s 的请求本地满、云端有空位：503 文案说明只能用本地机器', async (_label, opts) => {
    const pick = await importPick();

    const error = await pick(1, opts, 'local', true).then(
      () => null,
      (e: unknown) => e
    );

    expect(error).toBeInstanceOf(NoCapacityError);
    expect((error as Error).message).toContain('所有机器并发已满');
    expect((error as Error).message).toContain('只能使用本地机器');
    // 不能带 403 触发短语
    expect((error as Error).message).not.toContain('该账号未开通云端浏览器');
  });

  it('云端也没有空位：文案不提示（别把没有的兜底说成有）', async () => {
    const dbModule = await import('../../../config/database.js');
    const dbFn = dbModule.db as unknown as () => { first: (v?: unknown) => Promise<unknown> };
    const chain = dbFn();
    (chain.first as ReturnType<typeof vi.fn>).mockResolvedValueOnce({ count: 0 });

    const pick = await importPick();
    const error = await pick(1, { proxy: 'http://192.0.2.9:8080' }, 'local', true).then(
      () => null,
      (e: unknown) => e
    );

    expect(error).toBeInstanceOf(NoCapacityError);
    expect((error as Error).message).toBe('所有机器并发已满，请稍后再试');
  });

  it('不带本地专属选项的请求文案一字不变（base message 原样）', async () => {
    const pick = await importPick();

    const error = await pick(1, {}, 'local', true).then(
      () => null,
      (e: unknown) => e
    );

    expect(error).toBeInstanceOf(NoCapacityError);
    expect((error as Error).message).toBe('所有机器并发已满，请稍后再试');
  });
});
