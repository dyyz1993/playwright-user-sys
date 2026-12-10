/**
 * SessionService 单元测试
 * 测试会话服务的业务逻辑
 *
 * 注意: 此测试使用 Mock 策略
 * - 真实执行: SessionService 的业务逻辑
 * - Mock: Models 层、connectionManager、logger、createWebhookEvent、db
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { SessionStatus, WebhookEventType } from '../../../shared/types/index.js';

/** machine.model 在本文件里是全量 mock：findAvailable 抛出的两个错误按真实错误类的形状自己造 */
function capacityErrorFromModel(
  name: 'AllMachinesOverloadedError' | 'AllMachinesTrippedError',
  message: string,
  retryAfterMs: number
): Error {
  return Object.assign(new Error(message), { name, retryAfterMs });
}

// Shared mock for connectionManager - used by both mock registrations
const mockConnectionManager = {
  launchBrowser: vi.fn(),
  closeBrowser: vi.fn(),
  // 选不到机器时用来区分「没有在线的机器」和「并发槽全满」
  getAllConnectedMachines: vi.fn(() => ['machine-1']),
};

// Shared mock for 启动失败熔断器 - 验证 createBrowserSession 会按启动结果记账
const mockMachineBreaker = {
  recordLaunchSuccess: vi.fn(),
  recordLaunchFailure: vi.fn(),
};

vi.mock('../../../services/machine-circuit-breaker.service.js', () => ({
  machineBreaker: mockMachineBreaker,
}));

vi.mock('uuid', () => ({
  v4: vi.fn().mockReturnValue('session-001'),
}));

vi.mock('../../../models/user.model.js', () => ({
  UserModel: {
    deductCredits: vi.fn(),
  },
}));

vi.mock('../../../models/session/index.js', () => ({
  SessionModel: {
    create: vi.fn(),
    findById: vi.fn(),
    update: vi.fn(),
    markDisconnected: vi.fn(),
    countActiveByUserId: vi.fn().mockResolvedValue(0),
  },
}));

vi.mock('../../../models/machine.model.js', async (importOriginal) => {
  // 错误类（AllMachinesTrippedError / AllMachinesOverloadedError）要保留真实实现：
  // session.service 按 instanceof 判断「主力+扩容全部熔断/过载」后走兜底趟
  const actual = await importOriginal<typeof import('../../../models/machine.model.js')>();
  return {
    ...actual,
    MachineModel: {
      findAvailable: vi.fn(),
      incrementInstanceCount: vi.fn().mockResolvedValue(1),
      decrementInstanceCount: vi.fn().mockResolvedValue(1),
    },
  };
});

// 资源紧张时回收空闲会话（issue #100）：这里只验证 createBrowserSession 什么时候调它
const mockReclaimIdleSessionForCapacity = vi.fn();
vi.mock('../../../services/session-reclaim.service.js', () => ({
  reclaimIdleSessionForCapacity: mockReclaimIdleSessionForCapacity,
}));

// 会话亲和（feat/session-affinity）：mock 整个模块，只验证 session.service 在什么时候问它、
// 推断结果怎么进 findAvailable 的 preferMachineId。推断本身的查询逻辑在 session-affinity.test.ts 用真库测
const affinityMock = vi.hoisted(() => ({
  needs: vi.fn(),
  find: vi.fn(),
}));
vi.mock('../../../services/session-affinity.service.js', () => ({
  needsLoginStateAffinity: affinityMock.needs,
  findLoginStateHomeMachineId: affinityMock.find,
}));

vi.mock('../../../services/machine-grpc/index.js', () => ({
  connectionManager: mockConnectionManager,
}));

function createMockTrx(sessionData: Record<string, unknown> | null) {
  const queryBuilder: Record<string, ReturnType<typeof vi.fn>> = {
    where: vi.fn().mockReturnThis(),
    first: vi.fn().mockResolvedValue(sessionData),
    whereNotIn: vi.fn().mockReturnThis(),
    update: vi.fn().mockResolvedValue(1),
    decrement: vi.fn().mockResolvedValue(1),
    increment: vi.fn().mockResolvedValue(1),
    insert: vi.fn().mockResolvedValue([1]),
    raw: vi.fn((sql: string) => sql),
  };
  const trx = vi.fn().mockReturnValue(queryBuilder);
  return Object.assign(trx, queryBuilder);
}

function createCreateSessionTrx(userCredits = 100) {
  const sessionsChain = {
    where: vi.fn().mockReturnThis(),
    whereIn: vi.fn().mockReturnThis(),
    count: vi.fn().mockReturnThis(),
    first: vi.fn().mockResolvedValue({ count: 0 }),
    insert: vi.fn().mockResolvedValue([1]),
    update: vi.fn().mockResolvedValue(1),
  };
  const machinesChain = {
    where: vi.fn().mockReturnThis(),
    whereRaw: vi.fn().mockReturnThis(),
    first: vi.fn().mockResolvedValue({ id: 'machine-001', instance_count: 0, max_instances: 10 }),
    select: vi.fn().mockReturnThis(),
    forUpdate: vi.fn().mockReturnThis(),
    limit: vi.fn().mockResolvedValue([{ id: 'machine-001', instance_count: 0, max_instances: 10 }]),
    increment: vi.fn().mockResolvedValue(1),
  };
  const usersChain = {
    where: vi.fn().mockReturnThis(),
    first: vi.fn().mockResolvedValue({ id: 1, credits: userCredits }),
    decrement: vi.fn().mockResolvedValue(1),
    increment: vi.fn().mockResolvedValue(1),
  };
  const creditHistoryChain = {
    insert: vi.fn().mockResolvedValue([1]),
  };
  const trx = vi.fn().mockImplementation((table: string) => {
    if (table === 'sessions') return sessionsChain;
    if (table === 'machines') return machinesChain;
    if (table === 'users') return usersChain;
    if (table === 'credit_history') return creditHistoryChain;
    return { where: vi.fn().mockReturnThis(), first: vi.fn().mockResolvedValue(null) };
  });
  return Object.assign(trx, { sessionsChain, machinesChain, usersChain, creditHistoryChain });
}

vi.mock('../../../config/database.js', () => {
  // createBrowserSession 在建会话事务之前会读一次 allow_cloud（放置意图用），
  // 无容量时的「未开通提示」还会按 backend_type 数一遍云端机器：db(table) 返回一条通用链，
  // first 统一回 { allow_cloud: 0, count: 0 }（没开云端、没有云端机器）
  const universalChain = {
    where: vi.fn().mockReturnThis(),
    whereIn: vi.fn().mockReturnThis(),
    whereRaw: vi.fn().mockReturnThis(),
    count: vi.fn().mockReturnThis(),
    del: vi.fn().mockResolvedValue(1),
    insert: vi.fn().mockResolvedValue([1]),
    update: vi.fn().mockResolvedValue(1),
    first: vi.fn().mockResolvedValue({ allow_cloud: 0, count: 0 }),
  };
  return {
    db: Object.assign(
      vi.fn(() => universalChain),
      {
        transaction: vi.fn(),
      }
    ),
  };
});

vi.mock('../../../utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock('../../../utils/webhook.js', () => ({
  createWebhookEvent: vi.fn(),
}));

vi.mock('../../../config/env.js', () => ({
  env: {
    PUBLIC_MANAGER_URL: '',
    PUBLIC_MACHINE_ENDPOINT: '',
    MAX_SESSIONS_PER_USER: 5,
    MACHINE_RECLAIM_IDLE_UNDER_PRESSURE: 'true',
  },
}));

describe('SessionService', () => {
  let createBrowserSession: ReturnType<typeof vi.fn>;
  let handleSessionDisconnect: ReturnType<typeof vi.fn>;
  let releaseSessionFn: ReturnType<typeof vi.fn>;
  let UserModel: ReturnType<typeof vi.fn>;
  let SessionModel: ReturnType<typeof vi.fn>;
  let MachineModel: ReturnType<typeof vi.fn>;
  let connectionManager: ReturnType<typeof vi.fn>;
  let createWebhookEvent: ReturnType<typeof vi.fn>;
  let db: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    // clearAllMocks 不会清掉上一条用例没消费完的一次性返回值 / 抛错，这里重置，避免串到后面
    mockMachineBreaker.recordLaunchFailure.mockReset();
    mockMachineBreaker.recordLaunchSuccess.mockReset();
    const machineModuleForReset = await import('../../../models/machine.model.js');
    vi.mocked(machineModuleForReset.MachineModel.findAvailable).mockReset();
    // 默认有在线机器；「没有在线机器」的用例自己改成空
    mockConnectionManager.getAllConnectedMachines.mockReset();
    mockConnectionManager.getAllConnectedMachines.mockReturnValue(['machine-1']);

    const module = await import('../../../services/session.service.js');
    createBrowserSession = module.createBrowserSession;
    handleSessionDisconnect = module.handleSessionDisconnect;
    releaseSessionFn = module.releaseSession;

    const userModule = await import('../../../models/user.model.js');
    UserModel = userModule.UserModel;

    const sessionModule = await import('../../../models/session/index.js');
    SessionModel = sessionModule.SessionModel;
    mockReclaimIdleSessionForCapacity.mockReset();
    mockReclaimIdleSessionForCapacity.mockResolvedValue([]);

    const machineModule = await import('../../../models/machine.model.js');
    MachineModel = machineModule.MachineModel;

    const grpcModule = await import('../../../services/machine-grpc/index.js');
    connectionManager = grpcModule.connectionManager;

    const webhookModule = await import('../../../utils/webhook.js');
    createWebhookEvent = webhookModule.createWebhookEvent;

    const dbModule = await import('../../../config/database.js');
    db = dbModule.db;
  });

  // ========================================
  // SS-01: 创建会话 - 正常流程
  // ========================================
  it('应该成功创建浏览器会话', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: 'machine-001',
      ip: '192.168.1.1',
      proxyPort: 8082,
    });

    const trx = createCreateSessionTrx(100);
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    vi.mocked(connectionManager.launchBrowser).mockResolvedValue({
      port: 3000,
      browser_ws_endpoint: 'ws://localhost:9222',
    });

    vi.mocked(SessionModel.update).mockResolvedValue({
      id: 'session-001',
      machine_id: 'machine-001',
      port: 3000,
      status: SessionStatus.CREATED,
    });

    vi.mocked(createWebhookEvent).mockResolvedValue(undefined);

    const result = await createBrowserSession(1, { viewport: { width: 1920, height: 1080 } });

    expect(result.sessionId).toBe('session-001');
    expect(result.status).toBe(SessionStatus.CREATED);
    expect(result.machineId).toBe('machine-001');
    expect(result.browserWSEndpoint).toBe('ws://localhost:9222');
    expect(result.directUrl).toContain('sessionId=session-001');

    expect(MachineModel.findAvailable).toHaveBeenCalled();
    expect(db.transaction).toHaveBeenCalled();
    expect(trx.usersChain.decrement).toHaveBeenCalled();
    expect(connectionManager.launchBrowser).toHaveBeenCalledWith('machine-001', 'session-001', expect.any(Object));
    expect(SessionModel.update).toHaveBeenCalledWith(
      'session-001',
      expect.objectContaining({
        port: 3000,
        status: SessionStatus.CREATED,
      })
    );
    expect(createWebhookEvent).toHaveBeenCalledWith(1, WebhookEventType.SESSION_CREATED, expect.any(Object));
    // 启动成功：清掉这台机器的启动失败计数，且不记失败
    expect(mockMachineBreaker.recordLaunchSuccess).toHaveBeenCalledWith('machine-001');
    expect(mockMachineBreaker.recordLaunchFailure).not.toHaveBeenCalled();
  });

  it('SS-01b: 建会话时显式写入 start_time，不让它落到列默认值 CURRENT_TIMESTAMP', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: 'machine-001',
      ip: '192.168.1.1',
      proxyPort: 8082,
    });

    const trx = createCreateSessionTrx(100);
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));
    vi.mocked(connectionManager.launchBrowser).mockResolvedValue({
      port: 3000,
      browser_ws_endpoint: 'ws://localhost:9222',
    });
    vi.mocked(SessionModel.update).mockResolvedValue({
      id: 'session-001',
      machine_id: 'machine-001',
      port: 3000,
      status: SessionStatus.CREATED,
    });

    const before = Date.now();
    await createBrowserSession(1, {});

    // 浏览器启动完成前（启动最长要等 30 秒），点数监控已经在按这一列计时：
    // 不写的话它就是 CURRENT_TIMESTAMP 留下的时间文本，被按进程时区误读后一个新会话能被算成好几个小时
    const row = trx.sessionsChain.insert.mock.calls[0][0] as Record<string, unknown>;
    expect(row.start_time).toBeInstanceOf(Date);
    const startTime = (row.start_time as Date).getTime();
    expect(startTime).toBeGreaterThanOrEqual(before - 1000);
    expect(startTime).toBeLessThanOrEqual(Date.now() + 1000);
  });

  // ========================================
  // SS-02: 创建会话 - 用户不存在
  // ========================================
  it('用户不存在时应该抛出错误', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: 'machine-001',
      ip: '192.168.1.1',
      proxyPort: 8082,
    });

    const usersChain = {
      where: vi.fn().mockReturnThis(),
      first: vi.fn().mockResolvedValue(null),
    };
    const trx = vi.fn().mockImplementation((table: string) => {
      if (table === 'users') return usersChain;
      return { where: vi.fn().mockReturnThis(), first: vi.fn().mockResolvedValue(null) };
    });
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    await expect(createBrowserSession(999, {})).rejects.toThrow('用户不存在');
  });

  // ========================================
  // SS-03: 创建会话 - 点数不足
  // ========================================
  it('点数不足时应该抛出错误', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: 'machine-001',
      ip: '192.168.1.1',
      proxyPort: 8082,
    });

    const trx = createCreateSessionTrx(0);
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    await expect(createBrowserSession(1, {})).rejects.toThrow('点数不足');
  });

  // ========================================
  // SS-04: 创建会话 - 无可用机器
  // ========================================
  // issue #100：没有可用机器 → 先尝试回收 1 个空闲会话；回收不到才拒绝（NoCapacityError）
  it('没有可用机器、也回收不到空闲会话时抛 NoCapacityError', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue(null);
    mockReclaimIdleSessionForCapacity.mockResolvedValue([]);

    await expect(createBrowserSession(1, {})).rejects.toThrow('所有机器并发已满');

    expect(db.transaction).not.toHaveBeenCalled();
  });

  /** 让「满员 → 回收 1 个 → 再选机器」这条路径能走到启动浏览器那一步 */
  function arrangeReclaimThenAvailable(machine = { id: 'machine-001', ip: '192.168.1.1', proxyPort: 8082 }) {
    vi.mocked(MachineModel.findAvailable)
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(machine as never);
    mockReclaimIdleSessionForCapacity.mockResolvedValue(['sess-idle']);
    const trx = createCreateSessionTrx(100);
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));
    vi.mocked(connectionManager.launchBrowser).mockResolvedValue({ port: 3000, browser_ws_endpoint: 'ws://x' });
    vi.mocked(SessionModel.update).mockResolvedValue({});
    vi.mocked(createWebhookEvent).mockResolvedValue(undefined);
    return trx;
  }

  it('SS-04b: 机器全部满员时先回收 1 个空闲会话，再选一次机器并照常创建', async () => {
    arrangeReclaimThenAvailable();

    const result = await createBrowserSession(1, {});

    expect(mockReclaimIdleSessionForCapacity).toHaveBeenCalledTimes(1);
    expect(MachineModel.findAvailable).toHaveBeenCalledTimes(2);
    expect(result.sessionId).toBe('session-001');
    expect(result.machineId).toBe('machine-001');
    expect(connectionManager.launchBrowser).toHaveBeenCalledWith('machine-001', 'session-001', expect.any(Object));
  });

  it('SS-04c: 第一次就选到机器时不触发回收', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue({ id: 'machine-001', ip: '192.168.1.1', proxyPort: 8082 });
    const trx = createCreateSessionTrx(100);
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));
    vi.mocked(connectionManager.launchBrowser).mockResolvedValue({ port: 3000, browser_ws_endpoint: 'ws://x' });
    vi.mocked(SessionModel.update).mockResolvedValue({});
    vi.mocked(createWebhookEvent).mockResolvedValue(undefined);

    await createBrowserSession(1, {});

    expect(mockReclaimIdleSessionForCapacity).not.toHaveBeenCalled();
    expect(MachineModel.findAvailable).toHaveBeenCalledTimes(1);
  });

  it('SS-04d: 回收后仍选不到机器 → NoCapacityError', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue(null);
    mockReclaimIdleSessionForCapacity.mockResolvedValue(['sess-idle']);

    await expect(createBrowserSession(1, {})).rejects.toThrow('所有机器并发已满');
    // 主力+扩容两趟（第一趟 + 回收后重试）+ 新增的兜底趟
    expect(MachineModel.findAvailable).toHaveBeenCalledTimes(3);
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('SS-04e: NoCapacityError 带 retryAfterMs = 30000，供调用方回 503 + Retry-After', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue(null);
    mockReclaimIdleSessionForCapacity.mockResolvedValue([]);

    const error = await createBrowserSession(1, {}).catch((e: unknown) => e as Error);

    expect(error).toBeInstanceOf(Error);
    expect(error).toMatchObject({ name: 'NoCapacityError', retryAfterMs: 30000 });
  });

  it('SS-04f: 开关 MACHINE_RECLAIM_IDLE_UNDER_PRESSURE=false 时不回收，直接 NoCapacityError', async () => {
    const envModule = await import('../../../config/env.js');
    const envSpy = vi.spyOn(envModule, 'env', 'get').mockReturnValue({
      ...(envModule.env as Record<string, unknown>),
      MACHINE_RECLAIM_IDLE_UNDER_PRESSURE: 'false',
    });
    vi.mocked(MachineModel.findAvailable).mockResolvedValue(null);

    await expect(createBrowserSession(1, {})).rejects.toThrow('所有机器并发已满');

    // 不还原的话后面的用例都会带着「回收关闭」的开关（不能用 restoreAllMocks：它会把 uuid 等 vi.fn 的实现一起清掉）
    envSpy.mockRestore();
    expect(mockReclaimIdleSessionForCapacity).not.toHaveBeenCalled();
    // 主力一趟 + 新增的兜底趟
    expect(MachineModel.findAvailable).toHaveBeenCalledTimes(2);
  });

  it('SS-04g: 回收过程抛错也不能把创建请求带崩：按回收不到处理', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue(null);
    mockReclaimIdleSessionForCapacity.mockRejectedValue(new Error('reclaim boom'));

    await expect(createBrowserSession(1, {})).rejects.toThrow('所有机器并发已满');
  });

  it('SS-04h: 所有候选机器都过载时 AllMachinesOverloadedError 原样上抛，且不触发回收', async () => {
    const thrown = capacityErrorFromModel('AllMachinesOverloadedError', '所有 1 台有容量的机器都过载', 30000);
    vi.mocked(MachineModel.findAvailable).mockRejectedValue(thrown);

    const error = await createBrowserSession(1, {}).catch((e: unknown) => e as Error);

    // 原样上抛：同一个对象，不改写、不包一层
    expect(error).toBe(thrown);
    expect(mockReclaimIdleSessionForCapacity).not.toHaveBeenCalled();
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('SS-04i: 所有机器都在熔断冷却时 AllMachinesTrippedError 原样上抛，且不触发回收', async () => {
    const thrown = capacityErrorFromModel(
      'AllMachinesTrippedError',
      '所有机器都在启动失败熔断冷却中，约 12 秒后重试',
      12000
    );
    vi.mocked(MachineModel.findAvailable).mockRejectedValue(thrown);

    const error = await createBrowserSession(1, {}).catch((e: unknown) => e as Error);

    expect(error).toBe(thrown);
    expect(mockReclaimIdleSessionForCapacity).not.toHaveBeenCalled();
  });

  it('SS-04j: 回收后第二次选机器时全部过载 → AllMachinesOverloadedError 原样上抛', async () => {
    vi.mocked(MachineModel.findAvailable)
      .mockResolvedValueOnce(null)
      .mockRejectedValueOnce(
        capacityErrorFromModel('AllMachinesOverloadedError', '所有 1 台有容量的机器都过载', 30000)
      );
    mockReclaimIdleSessionForCapacity.mockResolvedValue(['sess-idle']);

    await expect(createBrowserSession(1, {})).rejects.toThrow('都过载');
    expect(db.transaction).not.toHaveBeenCalled();
  });

  it('SS-04k: 没有已连接机器（findAvailable 返回 null）→ NoCapacityError，文案说明是在线机器的问题', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue(null);
    mockReclaimIdleSessionForCapacity.mockResolvedValue([]);
    mockConnectionManager.getAllConnectedMachines.mockReturnValue([]);

    await expect(createBrowserSession(1, {}, true)).rejects.toMatchObject({
      name: 'NoCapacityError',
      message: '当前没有在线的机器，请稍后再试',
    });
  });

  it('SS-04l: 有在线机器但并发槽全满、回收不到空闲会话 → NoCapacityError，文案是并发已满', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue(null);
    mockReclaimIdleSessionForCapacity.mockResolvedValue([]);
    mockConnectionManager.getAllConnectedMachines.mockReturnValue(['machine-1', 'machine-2']);

    await expect(createBrowserSession(1, {}, true)).rejects.toMatchObject({
      name: 'NoCapacityError',
      message: '所有机器并发已满，请稍后再试',
    });
  });

  // ========================================
  // SS-05: 创建会话 - WebSocket 直连模式
  // ========================================
  it('WebSocket 直连模式应该设置 CONNECTED 状态', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: 'machine-001',
      ip: '192.168.1.1',
      proxyPort: 8082,
    });

    const trx = createCreateSessionTrx(100);
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    vi.mocked(connectionManager.launchBrowser).mockResolvedValue({
      port: 3000,
      browser_ws_endpoint: 'ws://localhost:9222',
    });

    vi.mocked(SessionModel.update).mockResolvedValue({});

    vi.mocked(createWebhookEvent).mockResolvedValue(undefined);

    const result = await createBrowserSession(1, {}, true);

    expect(result.status).toBe(SessionStatus.CONNECTED);
    expect(SessionModel.update).toHaveBeenCalledWith(
      'session-001',
      expect.objectContaining({
        status: SessionStatus.CONNECTED,
      })
    );
  });

  // ========================================
  // SS-06: 创建会话 - 使用公共端点
  // ========================================
  it('应该使用 PUBLIC_MACHINE_ENDPOINT 构建直连URL', async () => {
    const envModule = await import('../../../config/env.js');
    vi.spyOn(envModule, 'env', 'get').mockReturnValue({
      PUBLIC_MACHINE_ENDPOINT: 'public.example.com:8082',
      MAX_SESSIONS_PER_USER: 5,
      MACHINE_RECLAIM_IDLE_UNDER_PRESSURE: 'true',
    } as unknown as Record<string, unknown>);

    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: 'machine-001',
      ip: '192.168.1.1',
      proxyPort: 8082,
    });

    const trx = createCreateSessionTrx(100);
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    vi.mocked(connectionManager.launchBrowser).mockResolvedValue({
      port: 3000,
      browser_ws_endpoint: 'ws://localhost:9222',
    });

    vi.mocked(SessionModel.update).mockResolvedValue({});

    vi.mocked(createWebhookEvent).mockResolvedValue(undefined);

    const result = await createBrowserSession(1, {});

    expect(result.directUrl).toBe('ws://public.example.com:8082?sessionId=session-001');
  });

  // ========================================
  // SS-07: 创建会话 - 启动浏览器失败
  // ========================================
  it('启动浏览器失败时应该更新会话状态为 ERROR', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: 'machine-001',
      ip: '192.168.1.1',
    });

    const trx = createCreateSessionTrx(100);
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    vi.mocked(connectionManager.launchBrowser).mockRejectedValue(new Error('启动失败'));

    vi.mocked(SessionModel.update).mockResolvedValue({});

    await expect(createBrowserSession(1, {})).rejects.toThrow('启动浏览器实例失败');

    expect(SessionModel.update).toHaveBeenCalledWith('session-001', {
      status: SessionStatus.ERROR,
    });
    expect(MachineModel.decrementInstanceCount).toHaveBeenCalledWith('machine-001');
    // 启动失败：按错误记一笔，且不记成功
    expect(mockMachineBreaker.recordLaunchFailure).toHaveBeenCalledTimes(1);
    expect(mockMachineBreaker.recordLaunchFailure.mock.calls[0][0]).toBe('machine-001');
    expect((mockMachineBreaker.recordLaunchFailure.mock.calls[0][1] as Error).message).toBe('启动失败');
    expect(mockMachineBreaker.recordLaunchSuccess).not.toHaveBeenCalled();
  });

  // ========================================
  // SS-07b: 创建会话 - 启动失败要退回预扣的点数（issue #91）
  // ========================================
  it('启动浏览器失败时退回预扣的 1 点：加回余额、会话行清零、写一条 refund 流水', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: 'machine-001',
      ip: '192.168.1.1',
    });

    const trx = createCreateSessionTrx(100);
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    vi.mocked(connectionManager.launchBrowser).mockRejectedValue(new Error('启动失败'));
    vi.mocked(SessionModel.update).mockResolvedValue({});

    await expect(createBrowserSession(1, {})).rejects.toThrow('启动浏览器实例失败');

    // 预扣一次、退款一次，各一个事务
    expect(db.transaction).toHaveBeenCalledTimes(2);
    expect(trx.usersChain.decrement).toHaveBeenCalledTimes(1);
    expect(trx.usersChain.increment).toHaveBeenCalledWith('credits', 1);
    expect(trx.sessionsChain.update).toHaveBeenCalledWith({ credits_used: 0 });

    // 流水：预扣一条 use，退款一条 refund；退款那条要能对上会话
    const inserts = trx.creditHistoryChain.insert.mock.calls.map((call) => call[0] as Record<string, unknown>);
    expect(inserts.map((row) => row.action)).toEqual(['use', 'refund']);
    expect(inserts[1]).toMatchObject({ amount: 1, user_id: 1, balance_after: 100 });
    expect(String(inserts[1].metadata)).toContain('session-001');
  });

  it('Demo 会话没有预扣，启动失败时不退款', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: 'machine-001',
      ip: '192.168.1.1',
    });

    const trx = createCreateSessionTrx(100);
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    vi.mocked(connectionManager.launchBrowser).mockRejectedValue(new Error('启动失败'));
    vi.mocked(SessionModel.update).mockResolvedValue({});

    await expect(createBrowserSession(1, {}, false, true)).rejects.toThrow('启动浏览器实例失败');

    expect(trx.usersChain.decrement).not.toHaveBeenCalled();
    expect(trx.usersChain.increment).not.toHaveBeenCalled();
  });

  it('退款本身出错时不掩盖原始的启动失败错误', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: 'machine-001',
      ip: '192.168.1.1',
    });

    const trx = createCreateSessionTrx(100);
    // 用完即弃的一次性实现不能漏到后面的用例
    vi.mocked(db.transaction).mockReset();
    vi.mocked(db.transaction).mockImplementationOnce(async (fn: Function) => fn(trx));
    vi.mocked(db.transaction).mockRejectedValueOnce(new Error('db down'));
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    vi.mocked(connectionManager.launchBrowser).mockRejectedValue(new Error('Chrome 启动失败'));
    vi.mocked(SessionModel.update).mockResolvedValue({});

    await expect(createBrowserSession(1, {})).rejects.toThrow('启动浏览器实例失败: Chrome 启动失败');

    // 退款失败不影响会话被标成 error
    expect(SessionModel.update).toHaveBeenCalledWith('session-001', { status: SessionStatus.ERROR });
  });

  // ========================================
  // SS-08: 处理会话断开 - 正常流程
  // ========================================
  it('应该正确处理会话断开连接', async () => {
    const trx = createMockTrx({
      id: 'session-001',
      status: SessionStatus.CONNECTED,
      start_time: new Date(Date.now() - 5 * 60 * 1000),
      created_at: new Date(),
      duration: 0,
      credits_used: 0,
      user_id: 1,
    });

    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));
    vi.mocked(connectionManager.closeBrowser).mockResolvedValue(undefined);
    vi.mocked(createWebhookEvent).mockResolvedValue(undefined);

    await handleSessionDisconnect('session-001', 1, 'machine-001');

    expect(db.transaction).toHaveBeenCalled();
    expect(connectionManager.closeBrowser).toHaveBeenCalledWith('machine-001', 'session-001');
    expect(createWebhookEvent).toHaveBeenCalledWith(1, WebhookEventType.SESSION_DISCONNECTED, expect.any(Object));
  });

  // ========================================
  // SS-09: 处理会话断开 - 会话已断开
  // ========================================
  it('会话已断开时不应该重复处理', async () => {
    const trx = createMockTrx({
      id: 'session-001',
      status: SessionStatus.DISCONNECTED,
      start_time: new Date(),
      created_at: new Date(),
      duration: 300,
      credits_used: 5,
      user_id: 1,
    });

    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    await handleSessionDisconnect('session-001', 1, 'machine-001');

    expect(connectionManager.closeBrowser).not.toHaveBeenCalled();
  });

  // ========================================
  // SS-10: releaseSession - 正常释放
  // ========================================
  it('releaseSession 应该在事务中完成所有操作（多退少补结算）', async () => {
    const trx = createMockTrx({
      id: 'session-001',
      status: SessionStatus.CONNECTED,
      start_time: new Date(Date.now() - 2 * 60 * 1000),
      created_at: new Date(),
      duration: 0,
      credits_used: 1,
      user_id: 1,
    });

    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    const result = await releaseSessionFn({
      sessionId: 'session-001',
      userId: 1,
      machineId: 'machine-001',
    });

    expect(result.alreadyDisconnected).toBe(false);
    expect(result.duration).toBe(120);
    expect(result.creditsUsed).toBe(2);
    expect(trx.update).toHaveBeenCalled();
    expect(trx.decrement).toHaveBeenCalled();
    expect(trx.insert).toHaveBeenCalled();
  });

  // ========================================
  // SS-11: releaseSession - 已断开
  // ========================================
  it('releaseSession 已断开的会话返回 alreadyDisconnected', async () => {
    const trx = createMockTrx({
      id: 'session-001',
      status: SessionStatus.DISCONNECTED,
      duration: 100,
      credits_used: 2,
      user_id: 1,
    });

    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    const result = await releaseSessionFn({
      sessionId: 'session-001',
      userId: 1,
      machineId: 'machine-001',
    });

    expect(result.alreadyDisconnected).toBe(true);
    expect(result.duration).toBe(100);
    expect(result.creditsUsed).toBe(2);
  });

  // ========================================
  // SS-12: releaseSession - 会话不存在
  // ========================================
  it('releaseSession 不存在的会话应该抛出错误', async () => {
    const queryBuilder = {
      where: vi.fn().mockReturnThis(),
      first: vi.fn().mockResolvedValue(null),
      whereNotIn: vi.fn().mockReturnThis(),
      update: vi.fn().mockResolvedValue(1),
      decrement: vi.fn().mockResolvedValue(1),
      increment: vi.fn().mockResolvedValue(1),
      insert: vi.fn().mockResolvedValue([1]),
      raw: vi.fn((sql: string) => sql),
    };
    const trx = vi.fn().mockReturnValue(queryBuilder);
    Object.assign(trx, queryBuilder);

    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    await expect(
      releaseSessionFn({
        sessionId: 'nonexistent',
        userId: 1,
      })
    ).rejects.toThrow('会话不存在');
  });

  // ========================================
  // SS-13: releaseSession - 无机器不减少计数
  // ========================================
  it('releaseSession 无 machineId 时不减少机器实例计数', async () => {
    const trx = createMockTrx({
      id: 'session-001',
      status: SessionStatus.CONNECTED,
      start_time: new Date(),
      created_at: new Date(),
      duration: 0,
      credits_used: 1,
      user_id: 1,
    });

    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    const result = await releaseSessionFn({
      sessionId: 'session-001',
      userId: 1,
    });

    expect(result.alreadyDisconnected).toBe(false);
    const updateCalls = vi.mocked(trx.update).mock.calls;
    const machineUpdateCall = updateCalls.find(
      (call: unknown[]) =>
        call.length > 0 &&
        typeof call[0] === 'object' &&
        call[0] !== null &&
        'instance_count' in (call[0] as Record<string, unknown>)
    );
    expect(machineUpdateCall).toBeUndefined();
  });

  // ========================================
  // SS-14: 创建会话 - 达到会话上限
  // ========================================
  it('达到会话上限时应该抛出错误', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: 'machine-001',
      ip: '192.168.1.1',
      proxyPort: 8082,
    });

    const sessionsChain = {
      where: vi.fn().mockReturnThis(),
      whereIn: vi.fn().mockReturnThis(),
      count: vi.fn().mockReturnThis(),
      first: vi.fn().mockResolvedValue({ count: 5 }),
    };
    const usersChain = {
      where: vi.fn().mockReturnThis(),
      first: vi.fn().mockResolvedValue({ id: 1, credits: 100 }),
    };
    const trx = vi.fn().mockImplementation((table: string) => {
      if (table === 'sessions') return sessionsChain;
      if (table === 'users') return usersChain;
      return { where: vi.fn().mockReturnThis(), first: vi.fn().mockResolvedValue(null) };
    });

    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    await expect(createBrowserSession(1, {})).rejects.toThrow('Session limit reached');
  });

  // ========================================
  // SS-15: 创建会话 - 事务中机器不再可用
  // ========================================
  it('事务中机器不再可用时应该抛出错误', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: 'machine-001',
      ip: '192.168.1.1',
      proxyPort: 8082,
    });

    const sessionsChain = {
      where: vi.fn().mockReturnThis(),
      whereIn: vi.fn().mockReturnThis(),
      count: vi.fn().mockReturnThis(),
      first: vi.fn().mockResolvedValue({ count: 0 }),
    };
    const machinesChain = {
      where: vi.fn().mockReturnThis(),
      whereRaw: vi.fn().mockReturnThis(),
      select: vi.fn().mockReturnThis(),
      forUpdate: vi.fn().mockReturnThis(),
      limit: vi.fn().mockResolvedValue([]),
    };
    const usersChain = {
      where: vi.fn().mockReturnThis(),
      first: vi.fn().mockResolvedValue({ id: 1, credits: 100 }),
    };
    const trx = vi.fn().mockImplementation((table: string) => {
      if (table === 'sessions') return sessionsChain;
      if (table === 'machines') return machinesChain;
      if (table === 'users') return usersChain;
      return { where: vi.fn().mockReturnThis(), first: vi.fn().mockResolvedValue(null) };
    });

    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    await expect(createBrowserSession(1, {})).rejects.toThrow('Machine no longer available');
  });

  // ========================================
  // SS-16: 创建会话 - Demo 模式跳过积分检查
  // ========================================
  it('Demo 模式应该跳过积分检查和扣费', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: 'machine-001',
      ip: '192.168.1.1',
      proxyPort: 8082,
    });

    const trx = createCreateSessionTrx(0);
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    vi.mocked(connectionManager.launchBrowser).mockResolvedValue({
      port: 3000,
      browser_ws_endpoint: 'ws://localhost:9222',
    });

    vi.mocked(SessionModel.update).mockResolvedValue({});
    vi.mocked(createWebhookEvent).mockResolvedValue(undefined);

    const result = await createBrowserSession(1, {}, false, true);

    expect(result.sessionId).toBe('session-001');
    expect(trx.usersChain.decrement).not.toHaveBeenCalled();
  });

  // ========================================
  // SS-17: 创建会话 - PUBLIC_MANAGER_URL 端点
  // ========================================
  it('应该使用 PUBLIC_MANAGER_URL 构建 WebSocket 端点', async () => {
    const envModule = await import('../../../config/env.js');
    vi.spyOn(envModule, 'env', 'get').mockReturnValue({
      PUBLIC_MANAGER_URL: 'manager.example.com',
      PUBLIC_MACHINE_ENDPOINT: '',
      MAX_SESSIONS_PER_USER: 5,
      MACHINE_RECLAIM_IDLE_UNDER_PRESSURE: 'true',
    } as unknown as Record<string, unknown>);

    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: 'machine-001',
      ip: '192.168.1.1',
      proxyPort: 8082,
    });

    const trx = createCreateSessionTrx(100);
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    vi.mocked(connectionManager.launchBrowser).mockResolvedValue({
      port: 3000,
      browser_ws_endpoint: 'ws://localhost:9222',
    });

    vi.mocked(SessionModel.update).mockResolvedValue({});
    vi.mocked(createWebhookEvent).mockResolvedValue(undefined);

    const result = await createBrowserSession(1, {});

    expect(result.directUrl).toBe('ws://manager.example.com/ws/connect?sessionId=session-001');
  });

  // ========================================
  // SS-18: 创建会话 - 共享会话冲突
  // ========================================
  it('共享会话冲突时应该回滚实例计数并标记错误', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: 'machine-001',
      ip: '192.168.1.1',
      proxyPort: 8082,
    });

    const trx = createCreateSessionTrx(100);
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    const sharedError = new Error('活跃的共享数据会话');
    sharedError.code = 'SHARED_SESSION_EXISTS';
    vi.mocked(connectionManager.launchBrowser).mockRejectedValue(sharedError);

    vi.mocked(SessionModel.update).mockResolvedValue({});

    const machinesChain = {
      where: vi.fn().mockReturnThis(),
      // 建会话前读 allow_cloud 的链式调用也落在这条覆盖链上，first 要能调通（没开云端）
      first: vi.fn().mockResolvedValue({ allow_cloud: 0 }),
      decrement: vi.fn().mockResolvedValue(1),
    };
    vi.mocked(db).mockReturnValue(machinesChain);

    await expect(createBrowserSession(1, {})).rejects.toThrow('活跃的共享数据会话');

    expect(SessionModel.update).toHaveBeenCalledWith('session-001', {
      status: SessionStatus.ERROR,
    });
    expect(machinesChain.decrement).toHaveBeenCalledWith('instance_count', 1);
    // 会话级错误同样交给熔断器分类（由熔断器忽略，不计数）
    expect(mockMachineBreaker.recordLaunchFailure).toHaveBeenCalledTimes(1);
    expect((mockMachineBreaker.recordLaunchFailure.mock.calls[0][1] as Error).message).toBe('活跃的共享数据会话');
    expect(mockMachineBreaker.recordLaunchSuccess).not.toHaveBeenCalled();
    // 用户同样拿不到会话：预扣的点数要退回
    expect(trx.usersChain.increment).toHaveBeenCalledWith('credits', 1);
  });

  // ========================================
  // SS-19: 创建会话 - 积分扣减失败 (affectedRows === 0)
  // ========================================
  it('积分扣减失败时应该抛出错误', async () => {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: 'machine-001',
      ip: '192.168.1.1',
      proxyPort: 8082,
    });

    const trx = createCreateSessionTrx(100);
    trx.usersChain.decrement.mockResolvedValue(0);
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    await expect(createBrowserSession(1, {})).rejects.toThrow('积分不足，无法创建会话');
  });

  // ========================================
  // SS-20: 处理断开 - releaseSession 失败重新抛出
  // ========================================
  it('处理断开连接时 releaseSession 失败应该重新抛出错误', async () => {
    const queryBuilder = {
      where: vi.fn().mockReturnThis(),
      first: vi.fn().mockResolvedValue(null),
    };
    const trx = vi.fn().mockReturnValue(queryBuilder);
    Object.assign(trx, queryBuilder);

    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    await expect(handleSessionDisconnect('nonexistent', 1, 'machine-001')).rejects.toThrow('会话不存在');
  });

  // ========================================
  // SS-21: 处理断开 - 关闭浏览器失败仍发送 webhook
  // ========================================
  it('关闭浏览器失败时仍应发送 webhook 通知', async () => {
    const trx = createMockTrx({
      id: 'session-001',
      status: SessionStatus.CONNECTED,
      start_time: new Date(Date.now() - 60 * 1000),
      created_at: new Date(),
      duration: 0,
      credits_used: 0,
      user_id: 1,
    });

    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));
    vi.mocked(connectionManager.closeBrowser).mockRejectedValue(new Error('关闭失败'));
    vi.mocked(createWebhookEvent).mockResolvedValue(undefined);

    await handleSessionDisconnect('session-001', 1, 'machine-001');

    expect(connectionManager.closeBrowser).toHaveBeenCalledWith('machine-001', 'session-001');
    expect(createWebhookEvent).toHaveBeenCalledWith(1, WebhookEventType.SESSION_DISCONNECTED, expect.any(Object));
  });

  // ========================================
  // SS-22: releaseSession - 并发更新冲突 (updateResult === 0)
  // ========================================
  it('releaseSession 并发冲突时返回已断开状态', async () => {
    let firstCallCount = 0;
    const firstFn = vi.fn().mockImplementation(() => {
      firstCallCount++;
      if (firstCallCount === 1) {
        return Promise.resolve({
          id: 'session-001',
          status: SessionStatus.CONNECTED,
          start_time: new Date(),
          created_at: new Date(),
          duration: 0,
          credits_used: 1,
          user_id: 1,
        });
      }
      return Promise.resolve({
        id: 'session-001',
        status: SessionStatus.DISCONNECTED,
        duration: 50,
        credits_used: 2,
        user_id: 1,
      });
    });

    const queryBuilder = {
      where: vi.fn().mockReturnThis(),
      first: firstFn,
      whereNotIn: vi.fn().mockReturnThis(),
      update: vi.fn().mockResolvedValue(0),
      decrement: vi.fn().mockResolvedValue(1),
      increment: vi.fn().mockResolvedValue(1),
      insert: vi.fn().mockResolvedValue([1]),
      raw: vi.fn((sql: string) => sql),
    };
    const trx = vi.fn().mockReturnValue(queryBuilder);
    Object.assign(trx, queryBuilder);

    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    const result = await releaseSessionFn({
      sessionId: 'session-001',
      userId: 1,
    });

    expect(result.alreadyDisconnected).toBe(true);
    expect(result.duration).toBe(50);
    expect(result.creditsUsed).toBe(2);
  });

  // ========================================
  // SS-23: releaseSession - 积分退还 (creditsDiff < 0)
  // ========================================
  it('releaseSession 实际积分少于预扣时应退还差额', async () => {
    let firstCallCount = 0;
    const firstFn = vi.fn().mockImplementation(() => {
      firstCallCount++;
      if (firstCallCount === 1) {
        return Promise.resolve({
          id: 'session-001',
          status: SessionStatus.CONNECTED,
          start_time: new Date(Date.now() - 30 * 1000),
          created_at: new Date(),
          duration: 0,
          credits_used: 5,
          user_id: 1,
        });
      }
      return Promise.resolve({ id: 1, credits: 100 });
    });

    const queryBuilder = {
      where: vi.fn().mockReturnThis(),
      first: firstFn,
      whereNotIn: vi.fn().mockReturnThis(),
      update: vi.fn().mockResolvedValue(1),
      decrement: vi.fn().mockResolvedValue(1),
      increment: vi.fn().mockResolvedValue(1),
      insert: vi.fn().mockResolvedValue([1]),
      raw: vi.fn((sql: string) => sql),
    };
    const trx = vi.fn().mockReturnValue(queryBuilder);
    Object.assign(trx, queryBuilder);

    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    const result = await releaseSessionFn({
      sessionId: 'session-001',
      userId: 1,
      machineId: 'machine-001',
    });

    expect(result.alreadyDisconnected).toBe(false);
    expect(result.creditsUsed).toBe(1);
    expect(trx.increment).toHaveBeenCalled();
    expect(trx.insert).toHaveBeenCalled();
    const insertCall = trx.insert.mock.calls[0];
    expect(insertCall[0]).toEqual(
      expect.objectContaining({
        action: 'refund',
        amount: 4,
      })
    );
  });

  // ========================================
  // SS-24: releaseSession - 用户积分不足扣减时置零
  // ========================================
  it('releaseSession 用户积分不足时应将积分置零', async () => {
    let firstCallCount = 0;
    const firstFn = vi.fn().mockImplementation(() => {
      firstCallCount++;
      if (firstCallCount === 1) {
        return Promise.resolve({
          id: 'session-001',
          status: SessionStatus.CONNECTED,
          start_time: new Date(Date.now() - 120 * 1000),
          created_at: new Date(),
          duration: 0,
          credits_used: 0,
          user_id: 1,
        });
      }
      return Promise.resolve({ id: 1, credits: 0 });
    });

    let updateCallCount = 0;
    const updateFn = vi.fn().mockImplementation((data: unknown) => {
      updateCallCount++;
      return Promise.resolve(1);
    });

    const decrementFn = vi.fn().mockResolvedValue(0);

    const queryBuilder = {
      where: vi.fn().mockReturnThis(),
      first: firstFn,
      whereNotIn: vi.fn().mockReturnThis(),
      update: updateFn,
      decrement: decrementFn,
      increment: vi.fn().mockResolvedValue(1),
      insert: vi.fn().mockResolvedValue([1]),
      raw: vi.fn((sql: string) => sql),
    };
    const trx = vi.fn().mockReturnValue(queryBuilder);
    Object.assign(trx, queryBuilder);

    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));

    const result = await releaseSessionFn({
      sessionId: 'session-001',
      userId: 1,
      machineId: 'machine-001',
    });

    expect(result.alreadyDisconnected).toBe(false);
    expect(decrementFn).toHaveBeenCalled();
    expect(updateFn).toHaveBeenCalledTimes(3);
  });

  // ========================================
  // 会话亲和（feat/session-affinity）：需要亲和的会话把推断结果传给 findAvailable
  // ========================================
  function arrangeAffinityCreate(targetMachineId: string): void {
    vi.mocked(MachineModel.findAvailable).mockResolvedValue({
      id: targetMachineId,
      ip: '192.168.1.1',
      proxyPort: 8082,
    });
    const trx = createCreateSessionTrx(100);
    vi.mocked(db.transaction).mockImplementation(async (fn: Function) => fn(trx));
    vi.mocked(connectionManager.launchBrowser).mockResolvedValue({ port: 3000, browser_ws_endpoint: 'ws://x' });
  }

  it('AFF-S1: sharedUserData 会话创建时把推断到的机器作为 preferMachineId 传给 findAvailable', async () => {
    affinityMock.needs.mockReset();
    affinityMock.find.mockReset();
    affinityMock.needs.mockReturnValue(true);
    affinityMock.find.mockResolvedValue('aff-machine-home');
    arrangeAffinityCreate('aff-machine-home');

    const result = await createBrowserSession(1, { sharedUserData: true });

    expect(affinityMock.find).toHaveBeenCalledWith(1, expect.objectContaining({ sharedUserData: true }));
    expect(MachineModel.findAvailable).toHaveBeenCalledWith({
      preferMachineId: 'aff-machine-home',
      backend: 'local',
      tiers: ['primary', 'overflow'],
    });
    expect(result.machineId).toBe('aff-machine-home');
  });

  it('AFF-S2: storageStatePath 会话同样亲和', async () => {
    affinityMock.needs.mockReset();
    affinityMock.find.mockReset();
    affinityMock.needs.mockReturnValue(true);
    affinityMock.find.mockResolvedValue('aff-machine-path');
    arrangeAffinityCreate('aff-machine-path');

    const result = await createBrowserSession(1, { storageStatePath: '/tmp/fake-state.json' });

    expect(affinityMock.find).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ storageStatePath: '/tmp/fake-state.json' })
    );
    expect(MachineModel.findAvailable).toHaveBeenCalledWith({
      preferMachineId: 'aff-machine-path',
      backend: 'local',
      tiers: ['primary', 'overflow'],
    });
    expect(result.machineId).toBe('aff-machine-path');
  });

  it('AFF-S3: 内联 storageState 会话不亲和（登录态随请求注入，与机器无关）', async () => {
    affinityMock.needs.mockReset();
    affinityMock.find.mockReset();
    affinityMock.needs.mockReturnValue(false);
    arrangeAffinityCreate('machine-001');

    await createBrowserSession(1, { storageState: { cookies: [], origins: [] } });

    expect(affinityMock.find).not.toHaveBeenCalled();
    expect(MachineModel.findAvailable).toHaveBeenCalledWith({
      preferMachineId: undefined,
      backend: 'local',
      tiers: ['primary', 'overflow'],
    });
  });

  it('AFF-S4: SESSION_AFFINITY=false 时完全不走亲和', async () => {
    const envModule = await import('../../../config/env.js');
    const envSpy = vi.spyOn(envModule, 'env', 'get').mockReturnValue({
      ...(envModule.env as Record<string, unknown>),
      SESSION_AFFINITY: 'false',
    });
    affinityMock.needs.mockReset();
    affinityMock.find.mockReset();
    arrangeAffinityCreate('machine-001');

    try {
      await createBrowserSession(1, { sharedUserData: true });
      expect(affinityMock.find).not.toHaveBeenCalled();
      expect(MachineModel.findAvailable).toHaveBeenCalledWith({
        preferMachineId: undefined,
        backend: 'local',
        tiers: ['primary', 'overflow'],
      });
    } finally {
      // 不能用 restoreAllMocks：它会把 uuid 等 vi.fn 的实现一起清掉
      envSpy.mockRestore();
    }
  });

  it('AFF-S5: 推断失败不能挡建会话，按无亲和继续', async () => {
    affinityMock.needs.mockReset();
    affinityMock.find.mockReset();
    affinityMock.needs.mockReturnValue(true);
    affinityMock.find.mockRejectedValue(new Error('推断查询炸了'));
    arrangeAffinityCreate('machine-001');

    const result = await createBrowserSession(1, { sharedUserData: true });

    expect(result.machineId).toBe('machine-001');
    expect(MachineModel.findAvailable).toHaveBeenCalledWith({
      preferMachineId: undefined,
      backend: 'local',
      tiers: ['primary', 'overflow'],
    });
  });

  it('AFF-S6: 推断返回 null（如修订规则：有活跃共享会话）→ 无偏好，走普通分配', async () => {
    affinityMock.needs.mockReset();
    affinityMock.find.mockReset();
    affinityMock.needs.mockReturnValue(true);
    affinityMock.find.mockResolvedValue(null);
    arrangeAffinityCreate('machine-001');

    const result = await createBrowserSession(1, { sharedUserData: true });

    expect(affinityMock.find).toHaveBeenCalled();
    expect(MachineModel.findAvailable).toHaveBeenCalledWith({
      preferMachineId: undefined,
      backend: 'local',
      tiers: ['primary', 'overflow'],
    });
    expect(result.machineId).toBe('machine-001');
  });
});
