import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as grpc from '@grpc/grpc-js';
import { GRPC_AUTH_METADATA_KEY } from '@shared/grpc/auth.js';

/**
 * machine → manager 的 Register / Connect：配置了 GRPC_AUTH_SECRET 时每次调用都带 x-grpc-auth，
 * 未配置时不带这个键。
 */

const SECRET = 'unit-test-machine-secret-0123456789';

vi.mock('../../../../machine/grpc/system-info.js', () => ({
  getDiskSpace: vi.fn().mockResolvedValue(1000000),
  getDiskUsage: vi.fn().mockResolvedValue(50),
  getCpuUsage: vi.fn().mockReturnValue(10),
  getMemoryUsage: vi.fn().mockReturnValue(20),
  getLocalIpAddress: vi.fn().mockReturnValue('127.0.0.1'),
}));

vi.mock('../../../../machine/browser.service.js', () => ({
  browserService: {
    on: vi.fn(),
    getSessionStartTime: vi.fn(),
  },
}));

// 只测 GrpcClient 往 manager 发调用时带的元数据：服务端 handler 和心跳定时器都不需要，
// 留着真实的心跳 interval 会让进程退不出去
vi.mock('../../../../machine/grpc/service-handlers.js', () => ({
  serviceImplementation: {},
}));

vi.mock('../../../../machine/grpc/connection-manager.js', () => ({
  ConnectionManager: class {
    isConnected = () => false;
    getCall = () => null;
    setupStreamHandlers = vi.fn();
    setConnected = vi.fn();
    sendInitialHeartbeat = vi.fn();
    startHeartbeat = vi.fn();
    stopHeartbeat = vi.fn();
  },
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

type Captured = Array<{ request: unknown; metadata: grpc.Metadata | null }>;

interface FakeMachineServiceClient {
  registerCalls: Captured;
  connectCalls: Array<grpc.Metadata | undefined>;
  Register: (
    request: unknown,
    metadata: grpc.Metadata | null,
    callback: (err: null, response: unknown) => void
  ) => void;
  Connect: (metadata?: grpc.Metadata) => unknown;
}

function createFakeClient(): FakeMachineServiceClient {
  const client: FakeMachineServiceClient = {
    registerCalls: [],
    connectCalls: [],
    Register(request, metadata, callback) {
      client.registerCalls.push({ request, metadata });
      callback(null, { success: true, message: 'ok' });
    },
    Connect(metadata) {
      client.connectCalls.push(metadata);
      return { on: vi.fn(), write: vi.fn().mockReturnValue(true), end: vi.fn(), cancel: vi.fn() };
    },
  };
  return client;
}

describe('machine GrpcClient: gRPC 鉴权元数据（machine → manager）', () => {
  const original = process.env.GRPC_AUTH_SECRET;

  beforeEach(() => {
    delete process.env.GRPC_AUTH_SECRET;
  });

  afterEach(() => {
    if (original === undefined) {
      delete process.env.GRPC_AUTH_SECRET;
    } else {
      process.env.GRPC_AUTH_SECRET = original;
    }
  });

  /** 构造一个 GrpcClient，并把内部的 proto 客户端替换成假的（只记录传参） */
  async function createGrpcClientWithFakeClient() {
    const { GrpcClient } = await import('../../../../machine/grpc/index.js');
    const instance = new GrpcClient();
    const fake = createFakeClient();
    (instance as unknown as { client: FakeMachineServiceClient }).client = fake;
    return { instance, fake };
  }

  it('未配置密钥：Register / Connect 不带 x-grpc-auth', async () => {
    const { instance, fake } = await createGrpcClientWithFakeClient();

    await instance.register();
    expect(fake.registerCalls).toHaveLength(1);
    expect(fake.registerCalls[0].metadata?.get(GRPC_AUTH_METADATA_KEY)).toEqual([]);

    await instance.connect();
    expect(fake.connectCalls).toHaveLength(1);
    expect(fake.connectCalls[0]?.get(GRPC_AUTH_METADATA_KEY)).toEqual([]);
  });

  it('配置密钥：Register / Connect 每次都带 x-grpc-auth 且值正确', async () => {
    process.env.GRPC_AUTH_SECRET = SECRET;
    const { instance, fake } = await createGrpcClientWithFakeClient();

    await instance.register();
    expect(fake.registerCalls).toHaveLength(1);
    expect(fake.registerCalls[0].metadata?.get(GRPC_AUTH_METADATA_KEY)).toEqual([SECRET]);

    await instance.connect();
    // connect() 内部会再调一次 register() 刷新注册信息
    expect(fake.registerCalls.length).toBeGreaterThanOrEqual(2);
    for (const call of fake.registerCalls) {
      expect(call.metadata?.get(GRPC_AUTH_METADATA_KEY)).toEqual([SECRET]);
    }
    expect(fake.connectCalls).toHaveLength(1);
    expect(fake.connectCalls[0]?.get(GRPC_AUTH_METADATA_KEY)).toEqual([SECRET]);
  });
});
