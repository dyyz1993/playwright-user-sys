/**
 * FIX-D：截图失败回报消息（session_screenshot_failed）在管理端的分发与唤醒。
 *
 * 机器端 takeScreenshot 失败时发 session_screenshot_failed { session_id }（成功时不发）；
 * 管理端收到后唤醒等这个会话新截图的请求（截图接口随后照旧返回现有的图），日志记一条 warn。
 * 顺带覆盖成功路径：session_screenshot 在落库成功之后才唤醒等待者。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockMachineModel = vi.hoisted(() => ({
  findById: vi.fn(),
  update: vi.fn().mockResolvedValue(undefined),
  incrementInstanceCount: vi.fn().mockResolvedValue(undefined),
  decrementInstanceCount: vi.fn().mockResolvedValue(undefined),
  syncInstanceCount: vi.fn().mockResolvedValue(false),
}));

vi.mock('../../../../models/machine.model.js', () => ({ MachineModel: mockMachineModel }));

const mockSessionModel = vi.hoisted(() => ({
  findById: vi.fn(),
  update: vi.fn().mockResolvedValue(undefined),
  markDisconnected: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../../models/session/index.js', () => ({ SessionModel: mockSessionModel }));

vi.mock('../../../../models/user.model.js', () => ({ UserModel: { findById: vi.fn() } }));

const mockCreateWebhookEvent = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));

vi.mock('../../../../utils/webhook.js', () => ({
  createWebhookEvent: (...args: unknown[]) => mockCreateWebhookEvent(...args),
}));

const mockUpdateMachineStatus = vi.hoisted(() => vi.fn());

vi.mock('../../../../services/memory-store.service.js', () => ({
  memoryStore: {
    updateMachineStatus: mockUpdateMachineStatus,
    touchMachineHeartbeat: vi.fn().mockReturnValue(true),
    getMachine: vi.fn().mockReturnValue(undefined),
  },
}));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));

vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

import { ConnectionMessageHandler } from '../../../../services/machine-grpc/connection-message-handler.js';
import { screenshotWaiters } from '../../../../services/screenshot-waiter.service.js';

const SESSION_ID = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';
const MACHINE_ID = 'test-machine';

describe('ConnectionMessageHandler —— 截图失败回报唤醒等待者', () => {
  let handler: ConnectionMessageHandler;

  beforeEach(() => {
    vi.clearAllMocks();
    handler = new ConnectionMessageHandler({ sendCloseBrowserCommand: vi.fn() } as unknown as ConstructorParameters<
      typeof ConnectionMessageHandler
    >[0]);
  });

  afterEach(() => {
    // 等待者是模块级单例：用例自己负责清干净，这里兜底断言
    expect(screenshotWaiters.pendingCount()).toBe(0);
  });

  it('收到 session_screenshot_failed：立刻唤醒该会话的等待者，日志记 warn', async () => {
    const wait = screenshotWaiters.waitFor(SESSION_ID, 5000);
    expect(screenshotWaiters.pendingCount(SESSION_ID)).toBe(1);

    const startedAt = Date.now();
    await handler.handle(MACHINE_ID, {
      machine_id: MACHINE_ID,
      session_screenshot_failed: { session_id: SESSION_ID },
    } as never);
    const result = await wait.promise;

    expect(result).toBe('woken');
    expect(Date.now() - startedAt).toBeLessThan(1000);
    const warnTexts = mockLogger.warn.mock.calls.map((call) => String(call[0]));
    expect(warnTexts.some((text) => text.includes('截图失败') && text.includes(SESSION_ID))).toBe(true);
    expect(mockSessionModel.update).not.toHaveBeenCalled();
  });

  it('session_screenshot_failed 的 session_id 不合法：按不合法消息忽略，不唤醒', async () => {
    const wait = screenshotWaiters.waitFor(SESSION_ID, 50);

    await handler.handle(MACHINE_ID, {
      machine_id: MACHINE_ID,
      session_screenshot_failed: { session_id: 'a/b' },
    } as never);

    const result = await wait.promise;
    // 没被唤醒，等到自己的小上限收场
    expect(result).toBe('timeout');
    const ignoredWarns = mockLogger.warn.mock.calls.map((call) => String(call[0]));
    expect(ignoredWarns.some((text) => text.includes('忽略不合法') && text.includes('session_id'))).toBe(true);
    expect(screenshotWaiters.pendingCount()).toBe(0);
  });

  it('别的会话的 session_screenshot_failed 不会唤醒这个会话', async () => {
    const wait = screenshotWaiters.waitFor(SESSION_ID, 100);

    await handler.handle(MACHINE_ID, {
      machine_id: MACHINE_ID,
      session_screenshot_failed: { session_id: 'another-session-id-000000000000000000000' },
    } as never);

    const result = await wait.promise;
    expect(result).toBe('timeout');
  });

  it('收到 session_screenshot（成功路径）：落库成功之后才唤醒等待者', async () => {
    mockSessionModel.findById.mockResolvedValue({ id: SESSION_ID, user_id: 1 });
    const wait = screenshotWaiters.waitFor(SESSION_ID, 5000);

    await handler.handle(MACHINE_ID, {
      machine_id: MACHINE_ID,
      session_screenshot: { session_id: SESSION_ID, screenshot_url: '/screenshots/fresh.jpeg' },
    } as never);
    const result = await wait.promise;

    expect(result).toBe('woken');
    expect(mockSessionModel.update).toHaveBeenCalledWith(SESSION_ID, { screenshot_url: '/screenshots/fresh.jpeg' });
    expect(screenshotWaiters.pendingCount()).toBe(0);
  });

  it('落库失败（会话行已不存在）：不唤醒，等待者只能等超时', async () => {
    mockSessionModel.findById.mockResolvedValue(null);
    const wait = screenshotWaiters.waitFor(SESSION_ID, 100);

    await handler.handle(MACHINE_ID, {
      machine_id: MACHINE_ID,
      session_screenshot: { session_id: SESSION_ID, screenshot_url: '/screenshots/fresh.jpeg' },
    } as never);

    const result = await wait.promise;
    expect(result).toBe('timeout');
    expect(mockSessionModel.update).not.toHaveBeenCalled();
    expect(screenshotWaiters.pendingCount()).toBe(0);
  });
});
