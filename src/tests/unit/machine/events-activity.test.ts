/**
 * 机器端：/events 通道收到客户端消息时，除了会话级的 session.lastActivity，
 * 还要刷新 connection.lastActivity（空闲巡检看的是后者）。#99
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import type { WebSocket } from 'ws';

const mockBrowserService = vi.hoisted(() => ({
  getSessionPage: vi.fn(),
  getSessionConfig: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
  handleConnection: vi.fn(),
  handleDisconnection: vi.fn(),
  listBrowserTabs: vi.fn(async () => []),
  updateSessionActivity: vi.fn(),
  updateActivity: vi.fn(),
}));

vi.mock('../../../machine/browser.service.js', () => ({ browserService: mockBrowserService }));

vi.mock('../../../machine/session_handlers/events-helpers.js', () => ({
  sendNotification: vi.fn(),
  sendConfigSync: vi.fn(),
  sendResponse: vi.fn(),
  sendSessionEndedMessage: vi.fn(),
}));

vi.mock('../../../machine/session_handlers/events-mouse.js', () => ({
  handleMouseEvents: vi.fn(),
  handleNavigate: vi.fn(),
  handleGoBack: vi.fn(),
  handleGoForward: vi.fn(),
  handleReload: vi.fn(),
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { handleEventsConnection } from '../../../machine/session_handlers/events.handler.js';
import { activeEventConnections } from '../../../machine/session_handlers/events-types.js';

const SESSION_ID = '550e8400-e29b-41d4-a716-446655440000';

function makePage() {
  const page = new EventEmitter();
  return Object.assign(page, {
    isClosed: () => false,
    mainFrame: () => ({ url: () => 'https://example.com/' }),
  });
}

function makeWs(): WebSocket {
  const ws = new EventEmitter();
  Object.assign(ws, { readyState: 1, send: vi.fn(), close: vi.fn() });
  return ws as unknown as WebSocket;
}

beforeEach(() => {
  vi.clearAllMocks();
  mockBrowserService.getSessionPage.mockResolvedValue(makePage());
  mockBrowserService.getSessionConfig.mockReturnValue({ fps: 15 });
});

afterEach(() => {
  // /events 连接上挂着剪贴板轮询和活跃度刷新两个 interval，用完必须摘掉，否则进程退不出去
  for (const ws of activeEventConnections.keys()) {
    clearInterval(activeEventConnections.get(ws)?._clipboardPollInterval);
    clearInterval(activeEventConnections.get(ws)?._activityInterval);
    activeEventConnections.delete(ws);
  }
});

describe('/events 通道的消息刷新 connection.lastActivity（M1）', () => {
  it('EV-01: 客户端发来一条消息 → updateSessionActivity 和 updateActivity 都被调用（同一个 sessionId）', async () => {
    const ws = makeWs();
    await handleEventsConnection(ws, SESSION_ID);

    (ws as unknown as EventEmitter).emit(
      'message',
      Buffer.from(JSON.stringify({ type: 'mousemove', data: { x: 1, y: 2 } }))
    );

    expect(mockBrowserService.updateSessionActivity).toHaveBeenCalledTimes(1);
    expect(mockBrowserService.updateSessionActivity).toHaveBeenCalledWith(SESSION_ID);
    expect(mockBrowserService.updateActivity).toHaveBeenCalledTimes(1);
    expect(mockBrowserService.updateActivity).toHaveBeenCalledWith(SESSION_ID);
  });

  it('EV-02: 连发三条消息 → 每条都刷新 connection.lastActivity', async () => {
    const ws = makeWs();
    await handleEventsConnection(ws, SESSION_ID);

    for (let i = 0; i < 3; i++) {
      (ws as unknown as EventEmitter).emit('message', Buffer.from(JSON.stringify({ type: 'reload' })));
    }

    expect(mockBrowserService.updateActivity).toHaveBeenCalledTimes(3);
  });

  it('EV-03: 连接建立但客户端不发消息 → 不刷新（心跳由 ws 库处理，到不了 message 回调）', async () => {
    const ws = makeWs();
    await handleEventsConnection(ws, SESSION_ID);

    expect(mockBrowserService.updateActivity).not.toHaveBeenCalled();
    expect(mockBrowserService.updateSessionActivity).not.toHaveBeenCalled();
  });
});
