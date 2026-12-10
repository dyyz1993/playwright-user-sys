/**
 * GET /api/sessions/:id/screenshot 从机器回源截图的地址（FIX-E）。
 *
 * 本地缓存没有这张图时，管理端去机器的健康检查 HTTP 端口把图取回来。回源地址必须用
 * 注册时落库的机器 ip + 自报健康端口（与 gRPC 用 machine.ip:grpc_port 同一套数据）：
 * - 机器自报了端口（healthPort）→ 用它；
 * - 没报过（旧机器端，healthPort 为 null）→ 回落 9100；
 * - 机器行没了 / 没注册 ip → 没有可信的回源地址，不发 HTTP 请求，接口照旧返回 screenshot_url。
 *
 * 测试策略：Models / gRPC / fs / http 全量 mock，用 screenshotWaiters.wake 模拟「机器回报到达」，
 * 断言 http.get 的调用参数（照 session-screenshot-wait.test.ts 的写法）。
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { SessionStatus } from '../../../shared/types/index.js';
import { screenshotWaiters } from '../../../services/screenshot-waiter.service.js';

const SESSION_ID = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';
const MACHINE_ID = 'test-machine-a';
const SCREENSHOT_URL = '/screenshots/test-page.jpeg';
const MACHINE_IP = '10.0.0.5';

const httpGetMock = vi.hoisted(() => vi.fn());

// 控制器 `import http from 'http'`：default 和命名两种取法都指向同一个 mock
vi.mock('http', () => ({ default: { get: httpGetMock }, get: httpGetMock }));
vi.mock('node:http', () => ({ default: { get: httpGetMock }, get: httpGetMock }));

function makeSession(screenshotUrl: string | null) {
  return {
    id: SESSION_ID,
    user_id: 1,
    status: SessionStatus.CONNECTED,
    machine_id: MACHINE_ID,
    screenshot_url: screenshotUrl,
    remote_provider: null,
  };
}

function makeMachineInfo(healthPort: number | null) {
  return {
    id: MACHINE_ID,
    hostname: MACHINE_ID,
    ip: MACHINE_IP,
    grpcPort: 50052,
    proxyPort: 8082,
    healthPort,
    cpuUsage: 0,
    memoryUsage: 0,
    diskUsage: 0,
    instanceCount: 0,
    maxInstances: 10,
    status: 'online',
    backendType: 'local',
    schedulingTier: 'primary',
    remoteProviders: null,
    lastSeen: new Date(),
  };
}

vi.mock('../../../models/session/index.js', () => ({
  SessionModel: {
    findById: vi.fn(),
    update: vi.fn(),
  },
}));

vi.mock('../../../models/user.model.js', () => ({
  UserModel: {
    findByApiKey: vi.fn(),
  },
}));

vi.mock('../../../models/machine.model.js', () => ({
  MachineModel: {
    findById: vi.fn(),
    incrementInstanceCount: vi.fn(),
    decrementInstanceCount: vi.fn(),
  },
}));

vi.mock('../../../services/session.service.js', () => ({
  createBrowserSession: vi.fn(),
  releaseSession: vi.fn(),
}));

vi.mock('../../../services/machine-grpc/index.js', () => ({
  connectionManager: {
    requestScreenshot: vi.fn().mockResolvedValue(undefined),
    closeBrowser: vi.fn(),
  },
}));

vi.mock('../../../utils/webhook.js', () => ({
  createWebhookEvent: vi.fn(),
}));

vi.mock('../../../config/env.js', () => ({
  env: {
    VITE_FRONTEND_URL: 'http://localhost:5173',
    PUBLIC_MACHINE_ENDPOINT: '',
  },
}));

// 缓存里没有这张图（fs.access 失败）才会走「从机器回源」的分段
vi.mock('fs/promises', () => ({
  default: {
    access: vi.fn().mockRejectedValue(new Error('ENOENT')),
    mkdir: vi.fn().mockResolvedValue(undefined),
    writeFile: vi.fn().mockResolvedValue(undefined),
  },
}));

vi.mock('../../../utils/response.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../utils/response.js')>();
  return {
    getCapacityRetryAfterMs: actual.getCapacityRetryAfterMs,
    sendSuccess: vi.fn((reply, _data, _message, _statusCode) => {
      reply.status = vi.fn().mockReturnValue(reply);
      reply.send = vi.fn().mockReturnValue(reply);
      return reply;
    }),
    sendError: actual.sendError,
  };
});

import { getSessionScreenshot } from '../../../controllers/session.controller.js';
import { SessionModel } from '../../../models/session/index.js';
import { UserModel } from '../../../models/user.model.js';
import { MachineModel } from '../../../models/machine.model.js';
import { connectionManager } from '../../../services/machine-grpc/index.js';
import { sendSuccess } from '../../../utils/response.js';

/** http.get 的假实现：回调一个 200 响应，马上发完 data / end，让下载 promise 正常 resolve */
function stubHttpGetOk(): void {
  httpGetMock.mockImplementation((url: string, callback: (res: unknown) => void) => {
    const handlers = new Map<string, Array<(arg?: unknown) => void>>();
    const res = {
      statusCode: 200,
      on(event: string, handler: (arg?: unknown) => void) {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
        return res;
      },
    };
    queueMicrotask(() => {
      callback(res);
      for (const handler of handlers.get('data') ?? []) handler(Buffer.from('jpeg-bytes'));
      for (const handler of handlers.get('end') ?? []) handler();
    });
    return { on: vi.fn() };
  });
}

describe('getSessionScreenshot —— 回源地址用注册的机器 ip + 健康端口', () => {
  function makeRequest() {
    return {
      params: { id: SESSION_ID },
      headers: { 'x-api-key': 'valid-api-key' },
      log: { info: vi.fn(), error: vi.fn() },
      raw: new EventEmitter(),
    } as unknown as Parameters<typeof getSessionScreenshot>[0];
  }

  function makeReply() {
    return { code: vi.fn(), send: vi.fn() } as unknown as Parameters<typeof getSessionScreenshot>[1];
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(UserModel.findByApiKey).mockResolvedValue({ id: 1 } as never);
    vi.mocked(SessionModel.findById).mockResolvedValue(makeSession(SCREENSHOT_URL) as never);
    vi.mocked(connectionManager.requestScreenshot).mockResolvedValue(undefined);
    stubHttpGetOk();
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    // 等待者是模块级单例：任何用例漏清理都会串到后面的用例，这里兜底清空再断言
    expect(screenshotWaiters.pendingCount()).toBe(0);
  });

  it('机器行 ip=10.0.0.5、自报健康端口 9102：回源 URL 是 http://10.0.0.5:9102/screenshots/…', async () => {
    vi.mocked(MachineModel.findById).mockResolvedValue(makeMachineInfo(9102) as never);
    setTimeout(() => screenshotWaiters.wake(SESSION_ID), 20);

    await getSessionScreenshot(makeRequest(), makeReply());

    expect(httpGetMock).toHaveBeenCalledTimes(1);
    expect(String(httpGetMock.mock.calls[0][0])).toBe(`http://${MACHINE_IP}:9102${SCREENSHOT_URL}`);
    expect(sendSuccess).toHaveBeenCalledWith(expect.anything(), { screenshot_url: SCREENSHOT_URL });
  });

  it('机器行 healthPort 为 null（旧机器端没报过）：回源 URL 回落 9100', async () => {
    vi.mocked(MachineModel.findById).mockResolvedValue(makeMachineInfo(null) as never);
    setTimeout(() => screenshotWaiters.wake(SESSION_ID), 20);

    await getSessionScreenshot(makeRequest(), makeReply());

    expect(httpGetMock).toHaveBeenCalledTimes(1);
    expect(String(httpGetMock.mock.calls[0][0])).toBe(`http://${MACHINE_IP}:9100${SCREENSHOT_URL}`);
    expect(sendSuccess).toHaveBeenCalledWith(expect.anything(), { screenshot_url: SCREENSHOT_URL });
  });

  it('机器行不存在：不发 HTTP 请求，接口仍返回截图地址', async () => {
    vi.mocked(MachineModel.findById).mockResolvedValue(null as never);
    setTimeout(() => screenshotWaiters.wake(SESSION_ID), 20);

    await getSessionScreenshot(makeRequest(), makeReply());

    expect(httpGetMock).not.toHaveBeenCalled();
    expect(sendSuccess).toHaveBeenCalledWith(expect.anything(), { screenshot_url: SCREENSHOT_URL });
  });
});
