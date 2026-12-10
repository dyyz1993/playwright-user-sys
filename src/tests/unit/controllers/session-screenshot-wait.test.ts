/**
 * GET /api/sessions/:id/screenshot 等新截图的行为（FIX-D）。
 *
 * 机器端收到 request_screenshot 后回报 session_screenshot（成功，落库后唤醒等待者）/
 * session_screenshot_failed（失败，直接唤醒）。接口在发请求前登记等待，「被唤醒」和「到上限
 * （SCREENSHOT_WAIT_TIMEOUT_MS）」先到为准，之后不管有没有新图都照旧返回会话上现有的图。
 *
 * 测试策略：Models / gRPC 连接 / 响应工具全量 mock（照 session.controller.test.ts 的写法），
 * 用 screenshotWaiters.wake(sessionId) 模拟「机器回报到达」这条消息路径。
 */
import { describe, it, expect, beforeEach, vi, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import { SessionStatus } from '../../../shared/types/index.js';
import {
  screenshotWaiters,
  SCREENSHOT_WAIT_TIMEOUT_MS,
  REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS,
} from '../../../services/screenshot-waiter.service.js';

const OLD_URL = '/screenshots/start-blank.jpeg';
const NEW_URL = '/screenshots/fresh-page.jpeg';
const SESSION_ID = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';
const MACHINE_ID = 'test-machine';

function makeSession(screenshotUrl: string | null, remoteProvider: string | null = null) {
  return {
    id: SESSION_ID,
    user_id: 1,
    status: SessionStatus.CONNECTED,
    machine_id: MACHINE_ID,
    screenshot_url: screenshotUrl,
    // remote_provider 非空 = 云端会话（本地会话落库是 null）
    remote_provider: remoteProvider,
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

// 截断 session.controller 顶部 import 的服务依赖链：不再拉起数据库 / 机器模型的模块级初始化
vi.mock('../../../services/session.service.js', () => ({
  createBrowserSession: vi.fn(),
  releaseSession: vi.fn(),
}));

vi.mock('../../../models/machine.model.js', () => ({
  MachineModel: {
    incrementInstanceCount: vi.fn(),
    decrementInstanceCount: vi.fn(),
  },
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

// 截图地址按仓库目录拼本地路径再 fs.access；单测里让它当文件存在，跳过从 machine 下载那段网络逻辑
vi.mock('fs/promises', () => ({
  default: {
    access: vi.fn().mockResolvedValue(undefined),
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
import { connectionManager } from '../../../services/machine-grpc/index.js';
import { sendSuccess } from '../../../utils/response.js';

describe('getSessionScreenshot —— 等机器回报新截图再返回', () => {
  function makeRequest(raw?: EventEmitter) {
    return {
      params: { id: SESSION_ID },
      headers: { 'x-api-key': 'valid-api-key' },
      log: { info: vi.fn(), error: vi.fn() },
      raw: raw ?? new EventEmitter(),
    } as unknown as Parameters<typeof getSessionScreenshot>[0];
  }

  function makeReply() {
    return { code: vi.fn(), send: vi.fn() } as unknown as Parameters<typeof getSessionScreenshot>[1];
  }

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(UserModel.findByApiKey).mockResolvedValue({ id: 1 } as never);
    vi.mocked(connectionManager.requestScreenshot).mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllEnvs();
    // 等待者是模块级单例：任何用例漏清理都会串到后面的用例，这里兜底清空再断言
    expect(screenshotWaiters.pendingCount()).toBe(0);
  });

  it('等到了机器回报（wake）：返回新地址，用时远小于上限，且无残留等待者', async () => {
    vi.mocked(SessionModel.findById)
      .mockResolvedValueOnce(makeSession(OLD_URL))
      .mockResolvedValueOnce(makeSession(NEW_URL));

    // 模拟机器回报 session_screenshot → handleSessionScreenshot 落库后唤醒
    setTimeout(() => screenshotWaiters.wake(SESSION_ID), 20);

    const startedAt = Date.now();
    await getSessionScreenshot(makeRequest(), makeReply());
    const elapsed = Date.now() - startedAt;

    expect(elapsed).toBeLessThan(1000);
    expect(sendSuccess).toHaveBeenCalledWith(expect.anything(), { screenshot_url: NEW_URL });
    expect(screenshotWaiters.pendingCount()).toBe(0);
  });

  it('一直没等到：到上限（8000ms）才返回现有的图', async () => {
    vi.useFakeTimers();
    vi.mocked(SessionModel.findById)
      .mockResolvedValueOnce(makeSession(OLD_URL))
      .mockResolvedValueOnce(makeSession(OLD_URL));

    let settled = false;
    const pending = getSessionScreenshot(makeRequest(), makeReply()).then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(SCREENSHOT_WAIT_TIMEOUT_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await pending;

    expect(sendSuccess).toHaveBeenCalledWith(expect.anything(), { screenshot_url: OLD_URL });
    expect(screenshotWaiters.pendingCount()).toBe(0);
  });

  it('云端会话（remote_provider 非空）：等满云端上限（默认 20000ms）才返回现有的图', async () => {
    vi.useFakeTimers();
    vi.mocked(SessionModel.findById)
      .mockResolvedValueOnce(makeSession(OLD_URL, 'cf-free'))
      .mockResolvedValueOnce(makeSession(OLD_URL, 'cf-free'));

    let settled = false;
    const pending = getSessionScreenshot(makeRequest(), makeReply()).then(() => {
      settled = true;
    });

    // 先推到本地上限（8s）：云端会话不能在这里返回
    await vi.advanceTimersByTimeAsync(SCREENSHOT_WAIT_TIMEOUT_MS);
    expect(settled).toBe(false);

    // 再推到云端上限（20s）才超时返回
    await vi.advanceTimersByTimeAsync(REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS - SCREENSHOT_WAIT_TIMEOUT_MS);
    await pending;

    expect(sendSuccess).toHaveBeenCalledWith(expect.anything(), { screenshot_url: OLD_URL });
    expect(screenshotWaiters.pendingCount()).toBe(0);
  });

  it('云端会话：REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS 合法值生效（调用时读，可调小）', async () => {
    vi.stubEnv('REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS', '2000');
    vi.useFakeTimers();
    vi.mocked(SessionModel.findById)
      .mockResolvedValueOnce(makeSession(OLD_URL, 'cf-free'))
      .mockResolvedValueOnce(makeSession(OLD_URL, 'cf-free'));

    let settled = false;
    const pending = getSessionScreenshot(makeRequest(), makeReply()).then(() => {
      settled = true;
    });

    // 环境变量把云端上限调小到 2000：到点就该返回（旧实现写死 8000，在这里还没返回 = 红灯）
    await vi.advanceTimersByTimeAsync(2000);
    expect(settled).toBe(true);

    await pending;

    expect(sendSuccess).toHaveBeenCalledWith(expect.anything(), { screenshot_url: OLD_URL });
    expect(screenshotWaiters.pendingCount()).toBe(0);
  });

  it('本地会话（remote_provider 为空）不受云端变量影响：仍等满本地上限 8000ms', async () => {
    vi.stubEnv('REMOTE_SCREENSHOT_WAIT_TIMEOUT_MS', '2000');
    vi.useFakeTimers();
    vi.mocked(SessionModel.findById)
      .mockResolvedValueOnce(makeSession(OLD_URL))
      .mockResolvedValueOnce(makeSession(OLD_URL));

    let settled = false;
    const pending = getSessionScreenshot(makeRequest(), makeReply()).then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(SCREENSHOT_WAIT_TIMEOUT_MS - 1);
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(1);
    await pending;

    expect(sendSuccess).toHaveBeenCalledWith(expect.anything(), { screenshot_url: OLD_URL });
    expect(screenshotWaiters.pendingCount()).toBe(0);
  });

  it('同一个会话的两个并发请求都被一次回报唤醒', async () => {
    vi.mocked(SessionModel.findById)
      .mockResolvedValueOnce(makeSession(OLD_URL))
      .mockResolvedValueOnce(makeSession(OLD_URL))
      .mockResolvedValueOnce(makeSession(OLD_URL))
      .mockResolvedValueOnce(makeSession(NEW_URL));

    setTimeout(() => screenshotWaiters.wake(SESSION_ID), 20);

    const startedAt = Date.now();
    await Promise.all([
      getSessionScreenshot(makeRequest(), makeReply()),
      getSessionScreenshot(makeRequest(), makeReply()),
    ]);
    const elapsed = Date.now() - startedAt;

    expect(elapsed).toBeLessThan(1000);
    // 后读库的那个请求拿到新图（并发下两个都可能读到新值，这里至少不能还有人挂着）
    const urls = vi
      .mocked(sendSuccess)
      .mock.calls.map((call) => (call[1] as { screenshot_url: string }).screenshot_url);
    expect(urls).toContain(NEW_URL);
    expect(screenshotWaiters.pendingCount()).toBe(0);
  });

  it('发截图请求出错（机器离线等）：不等，立刻返回现有的图', async () => {
    vi.mocked(SessionModel.findById)
      .mockResolvedValueOnce(makeSession(OLD_URL))
      .mockResolvedValueOnce(makeSession(OLD_URL));
    vi.mocked(connectionManager.requestScreenshot).mockRejectedValue(new Error('机器未连接'));

    const startedAt = Date.now();
    await getSessionScreenshot(makeRequest(), makeReply());
    const elapsed = Date.now() - startedAt;

    expect(elapsed).toBeLessThan(1000);
    expect(sendSuccess).toHaveBeenCalledWith(expect.anything(), { screenshot_url: OLD_URL });
    expect(screenshotWaiters.pendingCount()).toBe(0);
  });

  it('客户端中途断开：立刻返回且不残留等待者', async () => {
    vi.mocked(SessionModel.findById)
      .mockResolvedValueOnce(makeSession(OLD_URL))
      .mockResolvedValueOnce(makeSession(OLD_URL));

    const raw = new EventEmitter();
    setTimeout(() => raw.emit('close'), 20);

    const startedAt = Date.now();
    await getSessionScreenshot(makeRequest(raw), makeReply());
    const elapsed = Date.now() - startedAt;

    expect(elapsed).toBeLessThan(1000);
    expect(sendSuccess).toHaveBeenCalledWith(expect.anything(), { screenshot_url: OLD_URL });
    expect(screenshotWaiters.pendingCount()).toBe(0);
  });

  it('别的会话的截图回报不会让这个会话提前返回', async () => {
    vi.useFakeTimers();
    vi.mocked(SessionModel.findById)
      .mockResolvedValueOnce(makeSession(OLD_URL))
      .mockResolvedValueOnce(makeSession(OLD_URL));

    let settled = false;
    const pending = getSessionScreenshot(makeRequest(), makeReply()).then(() => {
      settled = true;
    });

    await vi.advanceTimersByTimeAsync(100);
    screenshotWaiters.wake('another-session');
    await vi.advanceTimersByTimeAsync(100);
    // 别的会话唤醒之后，这个请求还在等
    expect(settled).toBe(false);

    await vi.advanceTimersByTimeAsync(SCREENSHOT_WAIT_TIMEOUT_MS);
    await pending;

    expect(sendSuccess).toHaveBeenCalledWith(expect.anything(), { screenshot_url: OLD_URL });
    expect(screenshotWaiters.pendingCount()).toBe(0);
  });
});
