import { EventEmitter } from 'events';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../../machine/browser.service.js', () => ({
  browserService: {
    getSessionPage: vi.fn(),
    getSessionConfig: vi.fn(),
    handleConnection: vi.fn(),
    handleDisconnection: vi.fn(),
    updateSessionActivity: vi.fn(),
    updateActivity: vi.fn(),
    updateSessionConfig: vi.fn(),
    listBrowserTabs: vi.fn(),
    on: vi.fn(),
    off: vi.fn(),
  },
}));

import { browserService, SessionConfig } from '../../../machine/browser.service.js';
import { handleEventsConnection } from '../../../machine/session_handlers/events-handler.js';

const mockedBrowserService = vi.mocked(browserService, true);

class FakeWebSocket extends EventEmitter {
  readyState = 1;
  bufferedAmount = 0;
  sent: string[] = [];

  send(data: string, _options: unknown, callback?: (error?: Error) => void): void {
    this.sent.push(data);
    callback?.();
  }

  close(code = 1000, reason = ''): void {
    this.readyState = 3;
    this.emit('close', code, Buffer.from(reason));
  }
}

const config: SessionConfig = {
  fps: 20,
  quality: 72,
  maxWidth: 1280,
  maxHeight: 800,
  clip: null,
  touchMode: 'touch',
  remoteCursor: false,
  remoteCursorPreview: false,
  remoteCursorCalibrated: false,
  interactionMode: 'virtual',
} as SessionConfig;

const page = {
  isClosed: () => false,
  on: vi.fn(),
  once: vi.fn(),
  off: vi.fn(),
  evaluate: vi.fn(async () => ({})),
  waitForFileChooser: vi.fn(async () => ({ isMultiple: () => false })),
};

const ws = new FakeWebSocket();

function parseMessages() {
  return ws.sent.map((message) => JSON.parse(message) as Record<string, unknown>);
}

beforeEach(() => {
  vi.clearAllMocks();
  ws.readyState = 1;
  ws.sent = [];
  mockedBrowserService.getSessionPage.mockResolvedValue(page as never);
  mockedBrowserService.getSessionConfig.mockReturnValue(config);
  mockedBrowserService.updateSessionConfig.mockReturnValue(true);
  mockedBrowserService.listBrowserTabs.mockResolvedValue([
    { tabId: 'tab-1', url: 'https://example.com/', active: true },
  ]);
});

afterEach(() => {
  ws.close(1000, 'test complete');
});

describe('events response request correlation', () => {
  it('sendResponse preserves requestId and omits it for legacy callers', async () => {
    const { sendResponse } = await import('../../../machine/session_handlers/events-helpers.js');
    const socket = new FakeWebSocket();
    const send = vi.spyOn(socket, 'send');

    sendResponse(socket as never, 'tab', { success: true }, 42);
    sendResponse(socket as never, 'legacy', { success: false, error: 'failed' });

    expect(JSON.parse(send.mock.calls[0][0] as string)).toEqual({
      type: 'response',
      requestType: 'tab',
      requestId: 42,
      data: { success: true },
    });
    expect(JSON.parse(send.mock.calls[1][0] as string)).toEqual({
      type: 'response',
      requestType: 'legacy',
      data: { success: false, error: 'failed' },
    });
  });

  it('returns tab list response with the original requestId', async () => {
    await handleEventsConnection(ws as never, 'session-1');
    await vi.waitFor(() => {
      expect(parseMessages().some((message) => message.type === 'configSync')).toBe(true);
    });

    ws.emit('message', Buffer.from(JSON.stringify({ type: 'tab', action: 'list', requestId: 'req-tab' })));
    await vi.waitFor(() => {
      expect(parseMessages()).toContainEqual({
        type: 'response',
        requestType: 'tab',
        requestId: 'req-tab',
        data: {
          success: true,
          tabs: [{ tabId: 'tab-1', url: 'https://example.com/', active: true }],
        },
      });
    });
  });

  it('returns updateConfig response with the original requestId', async () => {
    await handleEventsConnection(ws as never, 'session-1');
    await vi.waitFor(() => {
      expect(parseMessages().some((message) => message.type === 'configSync')).toBe(true);
    });

    mockedBrowserService.getSessionConfig.mockReturnValue({ ...config, fps: 30 });
    ws.emit('message', Buffer.from(JSON.stringify({ type: 'updateConfig', data: { fps: 30 }, requestId: 99 })));

    await vi.waitFor(() => {
      expect(parseMessages()).toContainEqual({
        type: 'response',
        requestType: 'updateConfig',
        requestId: 99,
        data: { success: true, config: { ...config, fps: 30 } },
      });
    });
    expect(mockedBrowserService.updateSessionConfig).toHaveBeenCalledWith('session-1', { fps: 30 });
  });
});
