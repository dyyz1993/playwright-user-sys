/**
 * 机器端：同一会话来了新的 /events 连接时，旧连接会被顶掉（closeSupersededEventConnections）。
 * 顶掉旧连接必须走完整的清理：摘掉它挂在 browserService / page / 焦点事件上的监听器，
 * 清掉它的剪贴板轮询和活跃度刷新两个 interval。
 *
 * 活跃度 interval 漏掉的话会一直给会话续命：空闲回收（#99 / #102）永远轮不到这个会话，
 * 心跳还会把这份假活跃报给管理端（#116）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import type { WebSocket } from 'ws';

const mockBrowserService = vi.hoisted(() => ({
  getSessionPage: vi.fn(),
  getSessionConfig: vi.fn(),
  handleConnection: vi.fn(),
  handleDisconnection: vi.fn(),
  listBrowserTabs: vi.fn(async () => []),
  updateSessionActivity: vi.fn(),
  updateActivity: vi.fn(),
}));

vi.mock('../../../../machine/browser.service.js', () => ({ browserService: mockBrowserService }));

vi.mock('../../../../machine/session_handlers/events-helpers.js', () => ({
  sendNotification: vi.fn(),
  sendConfigSync: vi.fn(),
  sendResponse: vi.fn(),
  sendSessionEndedMessage: vi.fn(),
}));

vi.mock('../../../../machine/session_handlers/events-mouse.js', () => ({
  handleMouseEvents: vi.fn(),
  handleNavigate: vi.fn(),
  handleGoBack: vi.fn(),
  handleGoForward: vi.fn(),
  handleReload: vi.fn(),
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { handleEventsConnection } from '../../../../machine/session_handlers/events.handler.js';
import { activeEventConnections } from '../../../../machine/session_handlers/events-types.js';

const SESSION_ID = '550e8400-e29b-41d4-a716-446655440000';

// browserService 的 on / off 用真实的 EventEmitter，才能数"还挂着几个监听器"
const serviceEmitter = new EventEmitter();
Object.assign(mockBrowserService, {
  on: serviceEmitter.on.bind(serviceEmitter),
  off: serviceEmitter.off.bind(serviceEmitter),
});

function makePage() {
  const page = new EventEmitter();
  return Object.assign(page, {
    isClosed: () => false,
    // 清理时会到页面上摘掉焦点监听器
    evaluate: vi.fn().mockResolvedValue(undefined),
    mainFrame: () => ({ url: () => 'https://example.com/' }),
  });
}

function makeWs(): WebSocket {
  const ws = new EventEmitter();
  Object.assign(ws, { readyState: 1, send: vi.fn(), close: vi.fn() });
  return ws as unknown as WebSocket;
}

function listenerCounts(emitter: EventEmitter): Array<[string | symbol, number]> {
  return emitter.eventNames().map((name) => [name, emitter.listenerCount(name)]);
}

beforeEach(() => {
  vi.clearAllMocks();
  serviceEmitter.removeAllListeners();
  // 只伪造 interval：连接上挂着剪贴板轮询和活跃度刷新两个 interval，数得清才说明没漏
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  mockBrowserService.getSessionPage.mockResolvedValue(makePage());
  mockBrowserService.getSessionConfig.mockReturnValue({ fps: 30 });
});

afterEach(() => {
  for (const ws of activeEventConnections.keys()) {
    clearInterval(activeEventConnections.get(ws)?._clipboardPollInterval);
    clearInterval(activeEventConnections.get(ws)?._activityInterval);
    activeEventConnections.delete(ws);
  }
  vi.useRealTimers();
});

describe('/events 通道：新连接顶掉同一会话的旧连接', () => {
  it('旧连接的监听器和两个 interval 都被清掉，会话不算断开', async () => {
    const page = makePage();
    mockBrowserService.getSessionPage.mockResolvedValue(page);

    const oldWs = makeWs();
    await handleEventsConnection(oldWs, SESSION_ID);

    const oldInfo = activeEventConnections.get(oldWs);
    expect(oldInfo?._activityInterval).toBeDefined();
    expect(oldInfo?._clipboardPollInterval).toBeDefined();
    const serviceListeners = listenerCounts(serviceEmitter);
    const pageListeners = listenerCounts(page);
    expect(serviceListeners.length).toBeGreaterThan(0);
    expect(pageListeners.length).toBeGreaterThan(0);
    const timerCount = vi.getTimerCount();

    const newWs = makeWs();
    await handleEventsConnection(newWs, SESSION_ID);

    // 旧连接从登记表里拿掉并被关闭，新连接顶上
    expect(activeEventConnections.has(oldWs)).toBe(false);
    expect(activeEventConnections.get(newWs)).toBeDefined();
    expect(vi.mocked(oldWs.close)).toHaveBeenCalled();

    // 监听器数量不变：新连接挂上了几个，旧连接就摘掉了几个
    expect(listenerCounts(serviceEmitter)).toEqual(serviceListeners);
    expect(listenerCounts(page)).toEqual(pageListeners);
    // interval 数量同理
    expect(vi.getTimerCount()).toBe(timerCount);

    // 会话还有连接在，不能被当成断开
    expect(mockBrowserService.handleDisconnection).not.toHaveBeenCalled();
  });
});
