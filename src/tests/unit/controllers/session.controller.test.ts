/**
 * Session Controller 单元测试
 * 测试会话控制器的业务逻辑
 *
 * 注意: 此测试使用 Mock 策略
 * - 真实执行: Controller 的业务逻辑
 * - Mock: Models 层、Session 服务、响应工具、配置
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { UserRole, SessionStatus } from '../../../shared/types/index.js';

/** session.service / machine.model 在本文件里是全量 mock，拿不到真实的错误类；
 * 管理端按「错误类名 + retryAfterMs」识别这类错误（见 utils/response.ts 的 getCapacityRetryAfterMs），
 * 真实错误类的形状由 session.service / machine.model 自己的测试保证。
 */
function capacityError(name: string, message: string, retryAfterMs: number): Error {
  return Object.assign(new Error(message), { name, retryAfterMs });
}

// Mock 所有依赖
vi.mock('../../../models/session/index.js', () => ({
  SessionModel: {
    findById: vi.fn(),
    findByUserId: vi.fn(),
    findAll: vi.fn(),
    update: vi.fn(),
    markDisconnected: vi.fn(),
    countActiveByUserId: vi.fn().mockResolvedValue(0),
  },
}));

vi.mock('../../../models/machine.model.js', () => ({
  MachineModel: {
    incrementInstanceCount: vi.fn().mockResolvedValue(1),
    decrementInstanceCount: vi.fn().mockResolvedValue(1),
  },
}));

vi.mock('../../../models/user.model.js', () => ({
  UserModel: {
    deductCredits: vi.fn(),
    findByApiKey: vi.fn(),
  },
}));

vi.mock('../../../services/session.service.js', () => ({
  createBrowserSession: vi.fn(),
  releaseSession: vi.fn(),
}));

vi.mock('../../../services/machine-grpc/index.js', () => ({
  connectionManager: {
    closeBrowser: vi.fn(),
  },
}));

vi.mock('../../../utils/response.js', async (importOriginal) => {
  // 容量类错误的识别用真实实现（按错误类名 + retryAfterMs）
  const actual = await importOriginal<typeof import('../../../utils/response.js')>();
  return {
    getCapacityRetryAfterMs: actual.getCapacityRetryAfterMs,
    sendSuccess: vi.fn((reply, _data, _message, _statusCode) => {
      reply.status = vi.fn().mockReturnValue(reply);
      reply.send = vi.fn().mockReturnValue(reply);
      return reply;
    }),
    sendError,
    sendCreated: vi.fn((reply, _data, _message) => {
      reply.status = vi.fn().mockReturnValue(reply);
      reply.send = vi.fn().mockReturnValue(reply);
      return reply;
    }),
    // 和真实实现保持同样的行为：先写 Retry-After 头，再走 sendError(reply, message, 503)
    sendServiceUnavailable: vi.fn((reply, message, retryAfterMs) => {
      reply.header = vi.fn().mockReturnValue(reply);
      reply.header('Retry-After', actual.toRetryAfterSeconds(retryAfterMs));
      reply.status = vi.fn().mockReturnValue(reply);
      reply.send = vi.fn().mockReturnValue(reply);
      sendError(reply, message, 503);
      return reply;
    }),
  };
});

const sendError = vi.hoisted(() => vi.fn());

vi.mock('../../../utils/webhook.js', () => ({
  createWebhookEvent: vi.fn(),
}));

vi.mock('../../../config/env.js', () => ({
  env: {
    VITE_FRONTEND_URL: 'http://localhost:5173',
    PUBLIC_MACHINE_ENDPOINT: '',
  },
}));

describe('SessionController', () => {
  let SessionModel: ReturnType<typeof vi.fn>;
  let MachineModel: ReturnType<typeof vi.fn>;
  let UserModel: ReturnType<typeof vi.fn>;
  let createBrowserSession: ReturnType<typeof vi.fn>;
  let sessionReleaseSession: ReturnType<typeof vi.fn>;
  let connectionManager: ReturnType<typeof vi.fn>;
  let sendSuccess: ReturnType<typeof vi.fn>;
  let sendError: ReturnType<typeof vi.fn>;
  let sendCreated: ReturnType<typeof vi.fn>;
  let createWebhookEvent: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.resetModules();

    const sessionModule = await import('../../../models/session/index.js');
    SessionModel = sessionModule.SessionModel;

    const machineModule = await import('../../../models/machine.model.js');
    MachineModel = machineModule.MachineModel;

    const userModule = await import('../../../models/user.model.js');
    UserModel = userModule.UserModel;

    const sessionServiceModule = await import('../../../services/session.service.js');
    createBrowserSession = sessionServiceModule.createBrowserSession;
    sessionReleaseSession = sessionServiceModule.releaseSession;

    const machineGrpcModule = await import('../../../services/machine-grpc/index.js');
    connectionManager = machineGrpcModule.connectionManager;

    const responseModule = await import('../../../utils/response.js');
    sendSuccess = responseModule.sendSuccess;
    sendError = responseModule.sendError;
    sendCreated = responseModule.sendCreated;

    const webhookModule = await import('../../../utils/webhook.js');
    createWebhookEvent = webhookModule.createWebhookEvent;
  });

  // ========================================
  // SESS-01: 创建会话成功
  // ========================================
  it('应该成功创建会话', async () => {
    const mockSessionResult = {
      sessionId: 'session-123',
      status: SessionStatus.CREATED,
      browserWSEndpoint: 'ws://localhost:9222',
      directUrl: 'ws://localhost:8082?sessionId=session-123',
      created_at: new Date(),
    };

    vi.mocked(createBrowserSession).mockResolvedValue(mockSessionResult);

    const { createSession } = await import('../../../controllers/session.controller.js');

    const request = {
      user: {
        id: 1,
        role: UserRole.USER,
      },
      body: {
        viewport: {
          width: 1280,
          height: 800,
        },
      },
      log: {
        info: vi.fn(),
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await createSession(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    expect(createBrowserSession).toHaveBeenCalledWith(1, request.body);
    expect(sendCreated).toHaveBeenCalledWith(
      reply,
      expect.objectContaining({
        id: 'session-123',
        status: SessionStatus.CREATED,
        viewerUrl: 'http://localhost:5173/viewer?sessionId=session-123',
      })
    );
  });

  // 已知坏样本：严格模式生效之前，调用方发的顶层 args 被静默丢弃（#65）；
  // 严格模式生效后如果不收下它，这些调用方会从"参数没生效"变成直接 400
  it('顶层 args 是 browserArgs 的别名：归一成 browserArgs 后再交给服务层', async () => {
    vi.mocked(createBrowserSession).mockResolvedValue({
      sessionId: 'session-123',
      status: SessionStatus.CREATED,
      browserWSEndpoint: 'ws://localhost:9222',
      created_at: new Date(),
    });

    const { createSession } = await import('../../../controllers/session.controller.js');

    const request = {
      user: { id: 1, role: UserRole.USER },
      body: { args: ['--site-per-process'] },
      log: { info: vi.fn(), error: vi.fn() },
    };
    const reply = { code: vi.fn(), send: vi.fn() };

    await createSession(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    expect(createBrowserSession).toHaveBeenCalledWith(1, { browserArgs: ['--site-per-process'] });
    expect(sendError).not.toHaveBeenCalled();
  });

  it('args 和 browserArgs 同时传：400，不交给服务层', async () => {
    const { createSession } = await import('../../../controllers/session.controller.js');
    // mock 是跨用例复用的同一个 spy，先清掉前面用例留下的调用记录
    vi.mocked(createBrowserSession).mockClear();

    const request = {
      user: { id: 1, role: UserRole.USER },
      body: { args: ['--mute-audio'], browserArgs: ['--site-per-process'] },
      log: { info: vi.fn(), error: vi.fn() },
    };
    const reply = { code: vi.fn(), send: vi.fn() };

    await createSession(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    expect(createBrowserSession).not.toHaveBeenCalled();
    expect(sendError).toHaveBeenCalledWith(reply, '无效的请求数据: browserArgs: args 和 browserArgs 只能传一个', 400);
  });

  // ========================================
  // SESS-02: 创建会话-未认证
  // ========================================
  it('用户未认证时创建会话应该返回401错误', async () => {
    const { createSession } = await import('../../../controllers/session.controller.js');

    const request = {
      user: null,
      body: {},
      log: {
        info: vi.fn(),
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await createSession(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    expect(sendError).toHaveBeenCalledWith(reply, '用户未认证', 401);
  });

  // ========================================
  // SESS-03: 创建会话-点数不足
  // ========================================
  it('用户点数不足时创建会话应该返回400错误', async () => {
    vi.mocked(createBrowserSession).mockRejectedValue(new Error('点数不足，请联系管理员充值'));

    const { createSession } = await import('../../../controllers/session.controller.js');

    const request = {
      user: {
        id: 1,
        role: UserRole.USER,
      },
      body: {},
      log: {
        info: vi.fn(),
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await createSession(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    expect(sendError).toHaveBeenCalledWith(reply, '点数不足，请联系管理员充值', 402);
  });

  // ========================================
  // SESS-03b: 创建会话-所有机器都在启动失败熔断冷却
  // ========================================
  it('所有机器都在熔断冷却时创建会话应该回 503 并带上可重试时间', async () => {
    vi.mocked(createBrowserSession).mockRejectedValue(new Error('所有机器都在启动失败熔断冷却中，约 12 秒后重试'));

    const { createSession } = await import('../../../controllers/session.controller.js');

    const request = {
      user: {
        id: 1,
        role: UserRole.USER,
      },
      body: {},
      log: {
        info: vi.fn(),
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await createSession(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    expect(sendError).toHaveBeenCalledWith(reply, '所有机器都在启动失败熔断冷却中，约 12 秒后重试', 503);
    // 只有文案、没有结构化重试时间：按默认 30 秒回
    expect(reply.header).toHaveBeenCalledWith('Retry-After', '30');
  });

  /** 三种「暂时不可用」都要回 503 + Retry-After（秒，向上取整） */
  async function createAndCatch(error: Error) {
    vi.mocked(createBrowserSession).mockRejectedValue(error);

    const { createSession } = await import('../../../controllers/session.controller.js');
    const reply = { code: vi.fn(), send: vi.fn() };
    const request = {
      user: { id: 1, role: UserRole.USER },
      body: {},
      log: { info: vi.fn(), error: vi.fn() },
    };

    await createSession(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    return reply;
  }

  it('所有机器并发已满（NoCapacityError）时回 503 + Retry-After: 30', async () => {
    const reply = await createAndCatch(capacityError('NoCapacityError', '所有机器并发已满，请稍后再试', 30000));

    expect(sendError).toHaveBeenCalledWith(reply, '所有机器并发已满，请稍后再试', 503);
    expect(reply.header).toHaveBeenCalledWith('Retry-After', '30');
  });

  it('所有候选机器都过载（AllMachinesOverloadedError）时回 503 + Retry-After: 30', async () => {
    const reply = await createAndCatch(
      capacityError('AllMachinesOverloadedError', '所有 1 台有容量的机器都过载', 30000)
    );

    expect(sendError).toHaveBeenCalledWith(reply, expect.stringContaining('都过载'), 503);
    expect(reply.header).toHaveBeenCalledWith('Retry-After', '30');
  });

  it('AllMachinesTrippedError 实例按它自己的 retryAfterMs 回 Retry-After（向上取整）', async () => {
    const reply = await createAndCatch(
      capacityError('AllMachinesTrippedError', '所有机器都在启动失败熔断冷却中，约 13 秒后重试', 12001)
    );

    expect(sendError).toHaveBeenCalledWith(reply, expect.stringContaining('约 13 秒后重试'), 503);
    expect(reply.header).toHaveBeenCalledWith('Retry-After', '13');
  });

  // ========================================
  // SESS-04: 获取会话详情成功
  // ========================================
  it('应该成功获取会话详情', async () => {
    const mockSession = {
      id: 'session-123',
      user_id: 1,
      status: SessionStatus.CONNECTED,
      machine_id: 'machine-1',
      port: 9222,
      options: { viewport: { width: 1280, height: 800 } },
      start_time: new Date(),
      end_time: null,
      duration: 0,
      screenshot_url: 'http://example.com/screenshot.png',
      created_at: new Date(),
      updated_at: new Date(),
    };

    vi.mocked(SessionModel.findById).mockResolvedValue(mockSession);

    const { getSession } = await import('../../../controllers/session.controller.js');

    const request = {
      user: {
        id: 1,
        role: UserRole.USER,
      },
      params: {
        id: 'session-123',
      },
      log: {
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await getSession(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    expect(SessionModel.findById).toHaveBeenCalledWith('session-123');
    expect(sendSuccess).toHaveBeenCalledWith(
      reply,
      expect.objectContaining({
        id: 'session-123',
        status: SessionStatus.CONNECTED,
      })
    );
  });

  // ========================================
  // SESS-05: 获取会话-无权访问
  // ========================================
  it('无权访问会话时应该返回403错误', async () => {
    const mockSession = {
      id: 'session-123',
      user_id: 2, // Different user
      status: SessionStatus.CONNECTED,
    };

    vi.mocked(SessionModel.findById).mockResolvedValue(mockSession);

    const { getSession } = await import('../../../controllers/session.controller.js');

    const request = {
      user: {
        id: 1,
        role: UserRole.USER, // Not admin
      },
      params: {
        id: 'session-123',
      },
      log: {
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await getSession(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    expect(sendError).toHaveBeenCalledWith(reply, '无权访问此会话', 403);
  });

  // ========================================
  // SESS-06: 获取会话-不存在
  // ========================================
  it('会话不存在时应该返回404错误', async () => {
    vi.mocked(SessionModel.findById).mockResolvedValue(null);

    const { getSession } = await import('../../../controllers/session.controller.js');

    const request = {
      user: {
        id: 1,
        role: UserRole.USER,
      },
      params: {
        id: 'nonexistent-session',
      },
      log: {
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await getSession(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    expect(sendError).toHaveBeenCalledWith(reply, '未找到指定的会话记录', 404);
  });

  // ========================================
  // SESS-07: 释放会话成功
  // ========================================
  it('应该成功释放会话', async () => {
    const mockSession = {
      id: 'session-123',
      user_id: 1,
      status: SessionStatus.CONNECTED,
      machine_id: 'machine-1',
      start_time: new Date(),
      duration: 0,
      credits_used: 0,
    };

    vi.mocked(SessionModel.findById).mockResolvedValue(mockSession);
    vi.mocked(sessionReleaseSession).mockResolvedValue({
      sessionId: 'session-123',
      duration: 120,
      creditsUsed: 2,
      alreadyDisconnected: false,
    });
    vi.mocked(connectionManager.closeBrowser).mockResolvedValue(undefined);
    vi.mocked(createWebhookEvent).mockResolvedValue(undefined);

    const { releaseSession } = await import('../../../controllers/session.controller.js');

    const request = {
      user: {
        id: 1,
        role: UserRole.USER,
      },
      params: {
        id: 'session-123',
      },
      log: {
        info: vi.fn(),
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await releaseSession(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    expect(sessionReleaseSession).toHaveBeenCalledWith({
      sessionId: 'session-123',
      userId: 1,
      machineId: 'machine-1',
    });
    expect(connectionManager.closeBrowser).toHaveBeenCalledWith('machine-1', 'session-123');
    expect(sendSuccess).toHaveBeenCalled();
  });

  // ========================================
  // SESS-08: 释放会话-已释放
  // ========================================
  it('会话已释放时应该直接返回成功', async () => {
    const mockSession = {
      id: 'session-123',
      user_id: 1,
      status: SessionStatus.DISCONNECTED,
      duration: 120,
      machine_id: 'machine-1',
      start_time: new Date(Date.now() - 120 * 1000),
    };

    vi.mocked(SessionModel.findById).mockResolvedValue(mockSession);
    vi.mocked(sessionReleaseSession).mockResolvedValue({
      sessionId: 'session-123',
      duration: 120,
      creditsUsed: 2,
      alreadyDisconnected: true,
    });
    vi.mocked(connectionManager.closeBrowser).mockClear();
    vi.mocked(createWebhookEvent).mockClear();

    const { releaseSession } = await import('../../../controllers/session.controller.js');

    const request = {
      user: {
        id: 1,
        role: UserRole.USER,
      },
      params: {
        id: 'session-123',
      },
      log: {
        info: vi.fn(),
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await releaseSession(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    expect(connectionManager.closeBrowser).toHaveBeenCalledWith('machine-1', 'session-123');
    expect(createWebhookEvent).not.toHaveBeenCalled();
    expect(sendSuccess).toHaveBeenCalledWith(
      reply,
      {
        id: 'session-123',
        status: SessionStatus.DISCONNECTED,
        duration: 120,
      },
      '会话已释放'
    );
  });

  // ========================================
  // SESS-09: 释放会话-无机器
  // ========================================
  it('会话无关联机器时应该标记为已断开', async () => {
    const mockSession = {
      id: 'session-123',
      user_id: 1,
      status: SessionStatus.CREATED,
      machine_id: null,
      start_time: new Date(),
    };

    vi.mocked(SessionModel.findById).mockResolvedValue(mockSession);
    vi.mocked(sessionReleaseSession).mockResolvedValue({
      sessionId: 'session-123',
      duration: 0,
      creditsUsed: 1,
      alreadyDisconnected: false,
    });

    const { releaseSession } = await import('../../../controllers/session.controller.js');

    const request = {
      user: {
        id: 1,
        role: UserRole.USER,
      },
      params: {
        id: 'session-123',
      },
      log: {
        info: vi.fn(),
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await releaseSession(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    expect(sessionReleaseSession).toHaveBeenCalledWith({
      sessionId: 'session-123',
      userId: 1,
      machineId: undefined,
    });
    expect(sendSuccess).toHaveBeenCalled();
  });

  // ========================================
  // SESS-10: 释放会话-关闭失败
  // ========================================
  it('关闭浏览器失败时应该仍然标记会话为已断开', async () => {
    const mockSession = {
      id: 'session-123',
      user_id: 1,
      status: SessionStatus.CONNECTED,
      machine_id: 'machine-1',
      start_time: new Date(),
      duration: 0,
      credits_used: 0,
    };

    vi.mocked(SessionModel.findById).mockResolvedValue(mockSession);
    vi.mocked(sessionReleaseSession).mockResolvedValue({
      sessionId: 'session-123',
      duration: 120,
      creditsUsed: 2,
      alreadyDisconnected: false,
    });
    vi.mocked(connectionManager.closeBrowser).mockRejectedValue(new Error('Connection lost'));
    vi.mocked(createWebhookEvent).mockResolvedValue(undefined);

    const { releaseSession } = await import('../../../controllers/session.controller.js');

    const request = {
      user: {
        id: 1,
        role: UserRole.USER,
      },
      params: {
        id: 'session-123',
      },
      log: {
        info: vi.fn(),
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await releaseSession(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    expect(sessionReleaseSession).toHaveBeenCalled();
    expect(sendSuccess).toHaveBeenCalledWith(
      reply,
      expect.objectContaining({
        status: SessionStatus.DISCONNECTED,
      }),
      '会话已释放'
    );
  });

  // ========================================
  // SESS-11: 获取用户会话列表
  // ========================================
  it('应该成功获取用户会话列表', async () => {
    const mockSessions = {
      items: [
        {
          id: 'session-1',
          status: SessionStatus.CONNECTED,
          created_at: new Date(),
        },
        {
          id: 'session-2',
          status: SessionStatus.DISCONNECTED,
          created_at: new Date(),
        },
      ],
      total: 2,
      page: 1,
      limit: 10,
      totalPages: 1,
    };

    vi.mocked(SessionModel.findByUserId).mockResolvedValue(mockSessions);

    const { getUserSessions } = await import('../../../controllers/session.controller.js');

    const request = {
      user: {
        id: 1,
        role: UserRole.USER,
      },
      query: {
        page: '1',
        limit: '10',
      },
      log: {
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await getUserSessions(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    // query 先过 sessionListQuerySchema：值合法则原样下传，另带上 schema 给出的默认排序
    expect(SessionModel.findByUserId).toHaveBeenCalledWith(1, {
      page: '1',
      limit: '10',
      sort: 'created_at',
      order: 'desc',
    });
    expect(sendSuccess).toHaveBeenLastCalledWith(reply, {
      ...mockSessions,
      items: mockSessions.items.map((item: Record<string, unknown>) => ({
        ...item,
        start_time: null,
        end_time: null,
        disconnected_at: null,
        last_activity: null,
        created_at: item.created_at instanceof Date ? item.created_at.toISOString() : item.created_at,
        updated_at: null,
      })),
    });
  });

  // ========================================
  // SESS-12: 管理员获取所有会话
  // ========================================
  it('管理员应该成功获取所有会话', async () => {
    const mockSessions = {
      items: [
        {
          id: 'session-1',
          user_id: 1,
          status: SessionStatus.CONNECTED,
        },
        {
          id: 'session-2',
          user_id: 2,
          status: SessionStatus.DISCONNECTED,
        },
      ],
      total: 2,
      page: 1,
      limit: 10,
      totalPages: 1,
    };

    vi.mocked(SessionModel.findAll).mockResolvedValue(mockSessions);

    const { getAllSessions } = await import('../../../controllers/session.controller.js');

    const request = {
      user: {
        id: 1,
        role: UserRole.ADMIN,
      },
      query: {
        page: '1',
        limit: '10',
      },
      log: {
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await getAllSessions(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    expect(SessionModel.findAll).toHaveBeenCalledWith({ page: '1', limit: '10', sort: 'created_at', order: 'desc' });
    expect(sendSuccess).toHaveBeenLastCalledWith(reply, {
      ...mockSessions,
      items: mockSessions.items.map((item: Record<string, unknown>) => ({
        ...item,
        start_time: null,
        end_time: null,
        disconnected_at: null,
        last_activity: null,
        created_at: null,
        updated_at: null,
      })),
    });
  });

  // ========================================
  // SESS-13: 非管理员获取所有会话
  // ========================================
  it('非管理员获取所有会话时应该返回403错误', async () => {
    const { getAllSessions } = await import('../../../controllers/session.controller.js');

    const request = {
      user: {
        id: 1,
        role: UserRole.USER, // Not admin
      },
      query: {},
      log: {
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await getAllSessions(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    expect(sendError).toHaveBeenCalledWith(reply, '无权访问', 403);
  });

  // ========================================
  // SESS-14: 管理员强制关闭会话
  // ========================================
  it('管理员应该成功强制关闭会话', async () => {
    const mockSession = {
      id: 'session-123',
      user_id: 2,
      status: SessionStatus.CONNECTED,
      machine_id: 'machine-1',
      start_time: new Date(),
      duration: 0,
      credits_used: 0,
    };

    vi.mocked(SessionModel.findById).mockResolvedValue(mockSession);
    vi.mocked(sessionReleaseSession).mockResolvedValue({
      sessionId: 'session-123',
      duration: 120,
      creditsUsed: 2,
      alreadyDisconnected: false,
    });
    vi.mocked(connectionManager.closeBrowser).mockResolvedValue(undefined);
    vi.mocked(createWebhookEvent).mockResolvedValue(undefined);

    const { closeSession } = await import('../../../controllers/session.controller.js');

    const request = {
      user: {
        id: 1,
        role: UserRole.ADMIN,
      },
      params: {
        id: 'session-123',
      },
      log: {
        info: vi.fn(),
        error: vi.fn(),
      },
    } as unknown as Record<string, unknown>;

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    } as unknown as Record<string, unknown>;

    await closeSession(request as unknown as Record<string, unknown>, reply as unknown as Record<string, unknown>);

    expect(sessionReleaseSession).toHaveBeenCalledWith({
      sessionId: 'session-123',
      userId: 2,
      machineId: 'machine-1',
      force: true,
    });
    expect(sendSuccess).toHaveBeenCalledWith(
      reply,
      expect.objectContaining({
        status: SessionStatus.DISCONNECTED,
      }),
      '会话已关闭'
    );
  });

  // ========================================
  // SESS-15: 获取截图-无效API Key
  // ========================================
  it('无效API Key时获取截图应该返回401错误', async () => {
    const mockSession = {
      id: 'session-123',
      user_id: 1,
      screenshot_url: 'http://example.com/screenshot.png',
    };

    vi.mocked(SessionModel.findById).mockResolvedValue(mockSession);
    vi.mocked(UserModel.findByApiKey).mockResolvedValue(null);

    const { getSessionScreenshot } = await import('../../../controllers/session.controller.js');

    const request = {
      params: {
        id: 'session-123',
      },
      headers: {
        'x-api-key': 'invalid-api-key',
      },
      log: {
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await getSessionScreenshot(
      request as unknown as Record<string, unknown>,
      reply as unknown as Record<string, unknown>
    );

    expect(UserModel.findByApiKey).toHaveBeenCalledWith('invalid-api-key');
    expect(sendError).toHaveBeenCalledWith(reply, '无效的 API Key', 401);
  });

  // ========================================
  // SESS-16: 获取截图-无权访问
  // ========================================
  it('无权访问会话截图时应该返回403错误', async () => {
    const mockSession = {
      id: 'session-123',
      user_id: 2, // Different user
      screenshot_url: 'http://example.com/screenshot.png',
    };

    const mockUser = {
      id: 1,
    };

    vi.mocked(SessionModel.findById).mockResolvedValue(mockSession);
    vi.mocked(UserModel.findByApiKey).mockResolvedValue(mockUser);

    const { getSessionScreenshot } = await import('../../../controllers/session.controller.js');

    const request = {
      params: {
        id: 'session-123',
      },
      headers: {
        'x-api-key': 'valid-api-key',
      },
      log: {
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await getSessionScreenshot(
      request as unknown as Record<string, unknown>,
      reply as unknown as Record<string, unknown>
    );

    expect(sendError).toHaveBeenCalledWith(reply, '无权访问该会话', 403);
  });

  // ========================================
  // SESS-17: 获取截图-无截图URL
  // ========================================
  it('会话无截图URL时应该返回404错误', async () => {
    const mockSession = {
      id: 'session-123',
      user_id: 1,
      screenshot_url: null, // No screenshot
    };

    const mockUser = {
      id: 1,
    };

    vi.mocked(SessionModel.findById).mockResolvedValue(mockSession);
    vi.mocked(UserModel.findByApiKey).mockResolvedValue(mockUser);

    const { getSessionScreenshot } = await import('../../../controllers/session.controller.js');

    const request = {
      params: {
        id: 'session-123',
      },
      headers: {
        'x-api-key': 'valid-api-key',
      },
      log: {
        error: vi.fn(),
      },
    };

    const reply = {
      code: vi.fn(),
      send: vi.fn(),
    };

    await getSessionScreenshot(
      request as unknown as Record<string, unknown>,
      reply as unknown as Record<string, unknown>
    );

    expect(sendError).toHaveBeenCalledWith(reply, '会话没有截图', 404);
  });
});
