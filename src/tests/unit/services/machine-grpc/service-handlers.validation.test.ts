import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as grpc from '@grpc/grpc-js';

const mockConnectionManager = vi.hoisted(() => ({
  addConnection: vi.fn(),
  isConnected: vi.fn().mockReturnValue(true),
  launchBrowser: vi.fn(async (_machineId: string, sessionId: string) => ({
    session_id: sessionId,
    success: true,
    browser_ws_endpoint: 'ws://x',
    port: 9222,
    error: '',
  })),
  closeBrowser: vi.fn().mockResolvedValue(true),
  getMachineStatus: vi
    .fn()
    .mockResolvedValue({ cpu_usage: 10, memory_usage: 20, active_sessions: 1, timestamp: 1700000000000 }),
}));

vi.mock('../../../../services/machine-grpc/index.js', () => ({
  connectionManager: mockConnectionManager,
}));

const mockMachineModel = vi.hoisted(() => ({
  findById: vi.fn(),
  update: vi.fn().mockResolvedValue(undefined),
  register: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../../models/machine.model.js', () => ({
  MachineModel: mockMachineModel,
}));

const mockUpdateMachineStatus = vi.hoisted(() => vi.fn());

vi.mock('../../../../services/memory-store.service.js', () => ({
  memoryStore: { updateMachineStatus: mockUpdateMachineStatus },
}));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));

vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

import { serviceImplementation } from '../../../../services/machine-grpc/service-handlers.js';
import { launchBrowserRequestSchema } from '@machine/grpc/launch-request.schema.js';

type Callback = (_err: grpc.ServiceError | null, _response?: unknown) => void;

function unaryCall(request: unknown, metadata: Record<string, string> = {}) {
  return {
    request,
    metadata: {
      get: (key: string) => (metadata[key] === undefined ? [] : [metadata[key]]),
    },
  } as unknown as grpc.ServerUnaryCall<unknown, unknown>;
}

/** 跑一个 unary handler，返回 (err, response) */
function run(
  handler: (_call: grpc.ServerUnaryCall<unknown, unknown>, _callback: Callback) => unknown,
  request: unknown,
  metadata: Record<string, string> = {}
): Promise<{ err: grpc.ServiceError | null; response: unknown }> {
  return new Promise((resolve, reject) => {
    try {
      handler(unaryCall(request, metadata), (err, response) => resolve({ err, response }));
    } catch (error) {
      reject(error);
    }
  });
}

const VALID_SESSION = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';

describe('manager gRPC service-handlers —— Register', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMachineModel.findById.mockResolvedValue(null);
  });

  it('合法请求：写库并回注册成功', async () => {
    const { err, response } = await run(serviceImplementation.Register, {
      machine_id: 'machine-001',
      name: 'node-a',
      ip_address: '192.168.1.10',
      grpc_port: 50052,
      proxy_port: 8080,
      max_sessions: 10,
    });

    expect(err).toBeNull();
    expect(response).toEqual({ success: true, message: '注册成功' });
    expect(mockMachineModel.register).toHaveBeenCalledWith({
      id: 'machine-001',
      hostname: 'node-a',
      ip: '192.168.1.10',
      grpcPort: 50052,
      proxyPort: 8080,
      // 请求没带 health_port（旧机器端形态）：新注册必写，落 null（截图回源回落 9100）
      healthPort: null,
      maxInstances: 10,
    });
    expect(mockUpdateMachineStatus).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['machine_id 非法字符', { machine_id: '../machine' }],
    ['machine_id 超长', { machine_id: 'a'.repeat(65) }],
    ['name 超长', { name: 'n'.repeat(256) }],
    ['ip_address 是 URL', { ip_address: 'http://169.254.169.254' }],
    ['grpc_port 超范围', { grpc_port: 70000 }],
    ['proxy_port 为 0', { proxy_port: 0 }],
    ['max_sessions 为 0', { max_sessions: 0 }],
    ['max_sessions 超上限', { max_sessions: 2000 }],
    ['max_sessions 不是数字', { max_sessions: 'abc' }],
  ])('非法请求（%s）回 INVALID_ARGUMENT 且不写库', async (_label, override) => {
    const { err, response } = await run(serviceImplementation.Register, {
      machine_id: 'machine-001',
      name: 'node-a',
      ip_address: '192.168.1.10',
      grpc_port: 50052,
      proxy_port: 8080,
      max_sessions: 10,
      ...override,
    });

    expect(err?.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(err?.message).toContain('无效的注册请求');
    expect(response).toBeUndefined();
    expect(mockMachineModel.register).not.toHaveBeenCalled();
    expect(mockMachineModel.update).not.toHaveBeenCalled();
    expect(mockUpdateMachineStatus).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalled();
  });

  it('request 为 null 时回 INVALID_ARGUMENT 而不是 INTERNAL', async () => {
    const { err } = await run(serviceImplementation.Register, null);
    expect(err?.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(mockMachineModel.register).not.toHaveBeenCalled();
  });
});

describe('manager gRPC service-handlers —— LaunchBrowser', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConnectionManager.isConnected.mockReturnValue(true);
  });

  it('合法请求：原样转发 session_id 和 options', async () => {
    const options = { user_agent: 'UA/1.0', viewport: { width: 1280, height: 720 }, args: ['--lang=zh-CN'] };
    const { err, response } = await run(
      serviceImplementation.LaunchBrowser,
      { session_id: VALID_SESSION, options },
      { machine_id: 'machine-001' }
    );

    expect(err).toBeNull();
    expect(response).toEqual(expect.objectContaining({ session_id: VALID_SESSION, success: true }));
    expect(mockConnectionManager.launchBrowser).toHaveBeenCalledWith('machine-001', VALID_SESSION, options);
  });

  it('缺 machine_id 元数据仍然回 INVALID_ARGUMENT（文案不变）', async () => {
    const { err } = await run(serviceImplementation.LaunchBrowser, { session_id: VALID_SESSION });
    expect(err?.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(err?.message).toBe('缺少机器 ID');
  });

  it('元数据里的 machine_id 格式非法回 INVALID_ARGUMENT', async () => {
    const { err } = await run(
      serviceImplementation.LaunchBrowser,
      { session_id: VALID_SESSION },
      { machine_id: 'machine 001' }
    );
    expect(err?.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(mockConnectionManager.launchBrowser).not.toHaveBeenCalled();
  });

  it('机器未连接仍然是 FAILED_PRECONDITION（语义不变）', async () => {
    mockConnectionManager.isConnected.mockReturnValue(false);
    const { err } = await run(
      serviceImplementation.LaunchBrowser,
      { session_id: VALID_SESSION },
      { machine_id: 'machine-001' }
    );
    expect(err?.code).toBe(grpc.status.FAILED_PRECONDITION);
  });

  it.each([
    ['session_id 路径穿越', { session_id: '../../etc/passwd' }],
    ['session_id 为空', { session_id: '' }],
    // 已知坏样本：--no-sandbox 不在启动参数白名单里
    ['不支持的启动参数', { session_id: VALID_SESSION, options: { args: ['--no-sandbox'] } }],
    ['视口尺寸非法', { session_id: VALID_SESSION, options: { viewport: { width: -1, height: 0 } } }],
    ['timezone 非法', { session_id: VALID_SESSION, options: { timezone: 'Mars/Olympus' } }],
  ])('非法请求（%s）回 INVALID_ARGUMENT 且不转发', async (_label, request) => {
    const { err } = await run(serviceImplementation.LaunchBrowser, request, { machine_id: 'machine-001' });
    expect(err?.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(err?.message).toContain('无效的启动浏览器请求');
    expect(mockConnectionManager.launchBrowser).not.toHaveBeenCalled();
  });

  it('和 machine 侧共用同一个 schema（两边判断一致）', () => {
    expect(
      launchBrowserRequestSchema.safeParse({ session_id: VALID_SESSION, options: { args: ['--no-sandbox'] } }).success
    ).toBe(false);
  });
});

describe('manager gRPC service-handlers —— CloseBrowser', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConnectionManager.isConnected.mockReturnValue(true);
    mockConnectionManager.closeBrowser.mockResolvedValue(true);
  });

  it('合法请求：回 closed', async () => {
    const { err, response } = await run(
      serviceImplementation.CloseBrowser,
      { session_id: VALID_SESSION },
      { machine_id: 'machine-001' }
    );
    expect(err).toBeNull();
    expect(response).toEqual({ session_id: VALID_SESSION, status: 'closed', error: '', duration: 0 });
    expect(mockConnectionManager.closeBrowser).toHaveBeenCalledWith('machine-001', VALID_SESSION);
  });

  it.each([
    ['session_id 路径穿越', { session_id: '../../etc/passwd' }],
    ['session_id 为空', { session_id: '' }],
    ['session_id 不是字符串', { session_id: 123 }],
    ['request 为 null', null],
  ])('非法请求（%s）回 INVALID_ARGUMENT', async (_label, request) => {
    const { err } = await run(serviceImplementation.CloseBrowser, request, { machine_id: 'machine-001' });
    expect(err?.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(mockConnectionManager.closeBrowser).not.toHaveBeenCalled();
  });

  it('缺 machine_id 元数据文案不变', async () => {
    const { err } = await run(serviceImplementation.CloseBrowser, { session_id: VALID_SESSION });
    expect(err?.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(err?.message).toBe('缺少机器 ID');
  });
});

describe('manager gRPC service-handlers —— GetMachineStatus', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockConnectionManager.isConnected.mockReturnValue(false);
    mockMachineModel.findById.mockResolvedValue(null);
  });

  it('机器未连接：回 online:false（语义不变）', async () => {
    const { err, response } = await run(serviceImplementation.GetMachineStatus, { machine_id: 'machine-001' });
    expect(err).toBeNull();
    expect(response).toEqual(expect.objectContaining({ machine_id: 'machine-001', online: false }));
  });

  it('机器已连接：回心跳里的指标', async () => {
    mockConnectionManager.isConnected.mockReturnValue(true);
    const { err, response } = await run(serviceImplementation.GetMachineStatus, { machine_id: 'machine-001' });
    expect(err).toBeNull();
    expect(response).toEqual(expect.objectContaining({ online: true, cpu_usage: 10, active_sessions: 1 }));
  });

  it('缺 machine_id 文案不变', async () => {
    const { err } = await run(serviceImplementation.GetMachineStatus, { machine_id: '' });
    expect(err?.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(err?.message).toBe('缺少机器 ID');
  });

  it.each(['machine 001', '../machine', 'a'.repeat(65), 123])(
    'machine_id 格式非法（%p）回 INVALID_ARGUMENT',
    async (machine_id) => {
      const { err } = await run(serviceImplementation.GetMachineStatus, { machine_id });
      expect(err?.code).toBe(grpc.status.INVALID_ARGUMENT);
      expect(err?.message).toContain('无效的获取机器状态请求');
    }
  );
});

describe('manager gRPC service-handlers —— Connect 首条消息', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  function duplexStream() {
    const handlers: Record<string, (_message: unknown) => void> = {};
    const call = {
      on: vi.fn((event: string, handler: (_message: unknown) => void) => {
        handlers[event] = handler;
      }),
      removeListener: vi.fn(),
      write: vi.fn().mockReturnValue(true),
      end: vi.fn(),
    };
    return { call, handlers };
  }

  const flush = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('首条消息 machine_id 合法且机器已注册：交给连接管理器', async () => {
    mockMachineModel.findById.mockResolvedValue({ id: 'machine-001' });
    const { call, handlers } = duplexStream();
    serviceImplementation.Connect(call as unknown as grpc.ServerDuplexStream<unknown, unknown>);
    await flush();

    handlers['data']({ machine_id: 'machine-001', heartbeat: null, session_status: null, session_screenshot: null });
    await flush();

    expect(call.write).not.toHaveBeenCalledWith(expect.objectContaining({ error: expect.anything() }));
    expect(call.end).not.toHaveBeenCalled();
  });

  it.each([
    ['machine_id 带路径', { machine_id: '../machine' }],
    ['machine_id 带空格', { machine_id: 'machine 001' }],
    ['machine_id 超长', { machine_id: 'a'.repeat(65) }],
    ['machine_id 不是字符串', { machine_id: 123 }],
    ['machine_id 缺失', {}],
  ])('首条消息 machine_id 非法（%s）：回错误并结束流', async (_label, message) => {
    mockMachineModel.findById.mockResolvedValue({ id: 'whatever' });
    const { call, handlers } = duplexStream();
    serviceImplementation.Connect(call as unknown as grpc.ServerDuplexStream<unknown, unknown>);
    await flush();

    handlers['data'](message);
    await flush();

    expect(call.write).toHaveBeenCalledWith({ error: { message: expect.stringContaining('缺少机器 ID') } });
    expect(call.end).toHaveBeenCalled();
    expect(mockMachineModel.findById).not.toHaveBeenCalled();
  });
});
