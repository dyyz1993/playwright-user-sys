import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { WebSocket } from 'ws';

/**
 * chrome-viewer / RemoteBrowserClient 在 /events 上新增（或改变了语义）的控制类消息：
 * 分发器既要做 Zod 校验（与上游其余消息一致），也不能把这些消息挡在外面。
 */
const mockBrowserService = vi.hoisted(() => ({
  updateSessionActivity: vi.fn(),
  updateActivity: vi.fn(),
  getTransformedCoordinates: vi.fn((_sessionId: string, x: number, y: number) => ({ tx: x, ty: y })),
  updateSessionConfig: vi.fn(() => true),
  getSessionConfig: vi.fn(() => ({ fps: 30 })),
  startRemoteCursorCalibration: vi.fn(async () => null),
  cancelRemoteCursorCalibration: vi.fn(async () => true),
  verifyRemoteCursorCalibration: vi.fn(async () => ({ status: 'failed', reason: 'cancelled' })),
}));

vi.mock('../../../../machine/browser.service.js', () => ({ browserService: mockBrowserService }));

vi.mock('../../../../machine/session_handlers/events-helpers.js', () => ({
  sendNotification: vi.fn(),
  sendConfigSync: vi.fn(),
  sendResponse: vi.fn(),
  sendSessionEndedMessage: vi.fn(),
}));

vi.mock('../../../../machine/session_handlers/events-tab.js', () => ({
  handleTabAction: vi.fn(async () => undefined),
  handlePaste: vi.fn(async () => undefined),
  handleRemoteClipboard: vi.fn(async () => undefined),
}));

vi.mock('../../../../machine/session_handlers/events-dialog.js', () => ({
  handleDialogRespond: vi.fn(async () => undefined),
  observeRemoteDialog: vi.fn(),
}));

vi.mock('../../../../machine/session_handlers/events-form.js', () => ({
  handleFileChooserSelect: vi.fn(async () => undefined),
  handleSetFormControl: vi.fn(async () => undefined),
  observeRemoteFileChooser: vi.fn(),
}));

vi.mock('../../../../machine/session_handlers/events-page.js', () => ({
  handlePageFind: vi.fn(async () => undefined),
}));

vi.mock('../../../../machine/session_handlers/events-mouse.js', () => ({
  handleMouseEvents: vi.fn(async () => true),
  handleNavigate: vi.fn(async () => undefined),
  handleGoBack: vi.fn(async () => undefined),
  handleGoForward: vi.fn(async () => undefined),
  handleReload: vi.fn(async () => undefined),
}));

vi.mock('../../../../machine/session_handlers/page-inject.js', () => ({
  injectFocusinScript: vi.fn(async () => undefined),
  injectMouseTrackingScript: vi.fn(async () => undefined),
  exposeFocusBridge: vi.fn(async () => undefined),
}));

import { handleIncomingEventMessage } from '../../../../machine/session_handlers/events-handler.js';
import { activeEventConnections } from '../../../../machine/session_handlers/events-types.js';
import { sendNotification, sendResponse } from '../../../../machine/session_handlers/events-helpers.js';
import { handleTabAction, handleRemoteClipboard } from '../../../../machine/session_handlers/events-tab.js';
import { handleDialogRespond } from '../../../../machine/session_handlers/events-dialog.js';
import { handleFileChooserSelect, handleSetFormControl } from '../../../../machine/session_handlers/events-form.js';
import { handlePageFind } from '../../../../machine/session_handlers/events-page.js';
import { handleMouseEvents } from '../../../../machine/session_handlers/events-mouse.js';

const mockedSendResponse = vi.mocked(sendResponse);
const mockedSendNotification = vi.mocked(sendNotification);

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { logger } from '@shared/utils/logger.js';

const SESSION_ID = '550e8400-e29b-41d4-a716-446655440000';
const INVALID = { success: false, error: 'Invalid message' };

type PageMock = {
  isClosed: () => boolean;
  mouse: Record<string, ReturnType<typeof vi.fn>>;
  keyboard: Record<string, ReturnType<typeof vi.fn>>;
};

function makePage(): PageMock {
  return {
    isClosed: () => false,
    mouse: { move: vi.fn(), down: vi.fn(), up: vi.fn(), click: vi.fn(), wheel: vi.fn() },
    keyboard: { down: vi.fn(), up: vi.fn(), press: vi.fn(), type: vi.fn() },
  };
}

function makeWs(): WebSocket {
  return { readyState: 1, close: vi.fn(), send: vi.fn() } as unknown as WebSocket;
}

function send(ws: WebSocket, message: unknown): Promise<void> {
  return handleIncomingEventMessage(ws, Buffer.from(JSON.stringify(message)));
}

let page: PageMock;
let ws: WebSocket;

beforeEach(() => {
  vi.clearAllMocks();
  page = makePage();
  ws = makeWs();
  activeEventConnections.set(ws, { page: page as never, sessionId: SESSION_ID, config: {}, listeners: {} });
});

afterEach(() => {
  activeEventConnections.delete(ws);
});

describe('/events 分发 - viewer 的 tab', () => {
  it('action=create（新建标签页）会被接受并交给处理器，requestId 原样往下传', async () => {
    await send(ws, { type: 'tab', action: 'create', requestId: 'cv-7' });

    expect(handleTabAction).toHaveBeenCalledWith(
      ws,
      SESSION_ID,
      page,
      { action: 'create', tabId: undefined },
      'tab',
      'cv-7'
    );
  });

  it('action=create 放在 data 里也认', async () => {
    await send(ws, { type: 'tab', data: { action: 'create' } });

    expect(handleTabAction).toHaveBeenCalledWith(
      ws,
      SESSION_ID,
      page,
      { action: 'create', tabId: undefined },
      'tab',
      undefined
    );
  });

  it('action 仍然只认已知的四种', async () => {
    await send(ws, { type: 'tab', action: 'explode' });

    expect(handleTabAction).not.toHaveBeenCalled();
    expect(logger.warn).toHaveBeenCalledWith(expect.stringContaining("Ignoring invalid 'tab' message"));
  });
});

describe('/events 分发 - viewer 的远端光标校准', () => {
  it('旧版 viewer 把 action 放在顶层：cancel 取消校准，不会反过来重新开始', async () => {
    await send(ws, { type: 'calibrateRemoteCursor', action: 'cancel' });

    expect(mockBrowserService.cancelRemoteCursorCalibration).toHaveBeenCalledWith(SESSION_ID);
    expect(mockBrowserService.startRemoteCursorCalibration).not.toHaveBeenCalled();
  });

  it('action 放在 data 里的 cancel 同样生效', async () => {
    await send(ws, { type: 'calibrateRemoteCursor', data: { action: 'cancel' } });

    expect(mockBrowserService.cancelRemoteCursorCalibration).toHaveBeenCalledWith(SESSION_ID);
    expect(mockBrowserService.startRemoteCursorCalibration).not.toHaveBeenCalled();
  });

  it('start：发起校准并把挑战点通知给 viewer', async () => {
    const challenge = { nonce: 'n-1', x: 10, y: 20, index: 0, total: 3, expiresAt: Date.now() + 10_000 };
    mockBrowserService.startRemoteCursorCalibration.mockResolvedValueOnce(challenge);

    await send(ws, { type: 'calibrateRemoteCursor', action: 'start' });

    expect(mockBrowserService.startRemoteCursorCalibration).toHaveBeenCalledWith(SESSION_ID, page);
    expect(mockedSendNotification).toHaveBeenCalledWith(ws, 'cursorCalibrationChallenge', {
      nonce: 'n-1',
      x: 10,
      y: 20,
      index: 0,
      total: 3,
      timeoutMs: 10000,
    });
  });

  it('action 不是 start / cancel：非法消息，不碰校准状态', async () => {
    await send(ws, { type: 'calibrateRemoteCursor', action: 'reset' });

    expect(mockBrowserService.startRemoteCursorCalibration).not.toHaveBeenCalled();
    expect(mockBrowserService.cancelRemoteCursorCalibration).not.toHaveBeenCalled();
    expect(mockedSendResponse).toHaveBeenCalledWith(ws, 'calibrateRemoteCursor', INVALID);
  });
});

describe('/events 分发 - viewer 的 updateClip / updateConfig', () => {
  it('updateClip 四个字段齐全：写入配置并回带 requestId 的响应', async () => {
    await send(ws, { type: 'updateClip', data: { x: 1, y: 2, width: 300, height: 200 }, requestId: 3 });

    expect(mockBrowserService.updateSessionConfig).toHaveBeenCalledWith(SESSION_ID, {
      clip: { x: 1, y: 2, width: 300, height: 200 },
    });
    expect(mockedSendResponse).toHaveBeenCalledWith(
      ws,
      'updateClip',
      { success: true, clip: { x: 1, y: 2, width: 300, height: 200 } },
      3
    );
  });

  it('updateClip 的 data 为 null：取消裁剪', async () => {
    await send(ws, { type: 'updateClip', data: null });

    expect(mockBrowserService.updateSessionConfig).toHaveBeenCalledWith(SESSION_ID, { clip: null });
    expect(mockedSendResponse).toHaveBeenCalledWith(ws, 'updateClip', { success: true, clip: undefined }, undefined);
  });

  it('updateClip 只给一部分字段：非法消息，不动配置', async () => {
    await send(ws, { type: 'updateClip', data: { x: 1, width: 300 }, requestId: 'cv-9' });

    expect(mockBrowserService.updateSessionConfig).not.toHaveBeenCalled();
    expect(mockedSendResponse).toHaveBeenCalledWith(ws, 'updateClip', INVALID, 'cv-9');
  });

  it('updateClip 包在 event 里、字段摊在 event 上（remote-control.html 的写法）', async () => {
    await send(ws, { type: 'event', event: { type: 'updateClip', x: 5, y: 6, width: 100, height: 50 } });

    expect(mockBrowserService.updateSessionConfig).toHaveBeenCalledWith(SESSION_ID, {
      clip: { x: 5, y: 6, width: 100, height: 50 },
    });
  });

  it('包在 event 里的 updateClip 不带 data：取消裁剪', async () => {
    await send(ws, { type: 'event', event: { type: 'updateClip' } });

    expect(mockBrowserService.updateSessionConfig).toHaveBeenCalledWith(SESSION_ID, { clip: null });
  });

  it('updateConfig：不认识的字段不进配置', async () => {
    await send(ws, { type: 'updateConfig', data: { fps: 30, evil: 'x' }, requestId: 1 });

    expect(mockBrowserService.updateSessionConfig).toHaveBeenCalledWith(SESSION_ID, { fps: 30 });
    expect(mockedSendResponse).toHaveBeenCalledWith(ws, 'updateConfig', { success: true, config: { fps: 30 } }, 1);
  });

  it('updateConfig：fps 越界 / touchMode 乱填 → 非法消息，不动配置', async () => {
    await send(ws, { type: 'updateConfig', data: { fps: 0 } });
    await send(ws, { type: 'updateConfig', data: { touchMode: 'magic' } });

    expect(mockBrowserService.updateSessionConfig).not.toHaveBeenCalled();
    expect(mockedSendResponse).toHaveBeenCalledWith(ws, 'updateConfig', INVALID);
  });

  it('包在 event 里的 updateConfig 与顶层消息同等对待', async () => {
    await send(ws, { type: 'event', event: { type: 'updateConfig', data: { touchMode: 'touch' } } });

    expect(mockBrowserService.updateSessionConfig).toHaveBeenCalledWith(SESSION_ID, { touchMode: 'touch' });
  });
});

describe('/events 分发 - viewer 的其余控制类消息', () => {
  it('remoteClipboard / dialogRespond / fileChooserSelect / setFormControl / pageFind 校验后交给处理器', async () => {
    await send(ws, { type: 'remoteClipboard', data: { mode: 'cut' }, requestId: 'a' });
    await send(ws, { type: 'dialogRespond', data: { dialogId: 's:1', action: 'dismiss' }, requestId: 'b' });
    await send(ws, {
      type: 'fileChooserSelect',
      data: { filePaths: ['/tmp/a.txt'], selector: 'input[type="file"]', backendNodeId: 0 },
      requestId: 'c',
    });
    await send(ws, { type: 'setFormControl', data: { selector: '#color', value: '#112233' }, requestId: 'd' });
    await send(ws, { type: 'pageFind', data: { action: 'next', query: 'hello' }, requestId: 'e' });

    expect(handleRemoteClipboard).toHaveBeenCalledWith(ws, SESSION_ID, { mode: 'cut' }, 'remoteClipboard', 'a');
    expect(handleDialogRespond).toHaveBeenCalledWith(
      ws,
      SESSION_ID,
      { dialogId: 's:1', action: 'dismiss' },
      'dialogRespond',
      'b'
    );
    expect(handleFileChooserSelect).toHaveBeenCalledWith(
      ws,
      SESSION_ID,
      page,
      { filePaths: ['/tmp/a.txt'], selector: 'input[type="file"]', backendNodeId: 0 },
      'fileChooserSelect',
      'c'
    );
    expect(handleSetFormControl).toHaveBeenCalledWith(
      ws,
      SESSION_ID,
      page,
      { selector: '#color', value: '#112233' },
      'setFormControl',
      'd'
    );
    expect(handlePageFind).toHaveBeenCalledWith(
      ws,
      SESSION_ID,
      page,
      { action: 'next', query: 'hello' },
      'pageFind',
      'e'
    );
  });

  it.each([
    ['remoteClipboard 的 mode 乱填', { type: 'remoteClipboard', data: { mode: 'paste' } }],
    ['dialogRespond 缺 dialogId', { type: 'dialogRespond', data: { action: 'accept' } }],
    ['fileChooserSelect 没有文件', { type: 'fileChooserSelect', data: { filePaths: [] } }],
    ['setFormControl 缺 value', { type: 'setFormControl', data: { selector: '#color' } }],
    ['pageFind 的 action 乱填', { type: 'pageFind', data: { action: 'replace' } }],
  ])('非法的 %s：回 Invalid message 并带上 requestId，不交给处理器，不断连接', async (_label, message) => {
    await expect(send(ws, { ...message, requestId: 'cv-x' })).resolves.toBeUndefined();

    expect(mockedSendResponse).toHaveBeenCalledWith(ws, message.type, INVALID, 'cv-x');
    expect(handleRemoteClipboard).not.toHaveBeenCalled();
    expect(handleDialogRespond).not.toHaveBeenCalled();
    expect(handleFileChooserSelect).not.toHaveBeenCalled();
    expect(handleSetFormControl).not.toHaveBeenCalled();
    expect(handlePageFind).not.toHaveBeenCalled();
    expect(ws.close).not.toHaveBeenCalled();
  });
});

describe('/events 分发 - 两个 viewer 的鼠标 / 键盘热路径消息', () => {
  // 这里只看分发器把什么交给了处理器（校验放行、字段在哪一层、requestId 有没有带到）；
  // 处理器怎么把鼠标事件打到页面上由 events-mouse.test.ts 负责
  it('browser-viewer.js 透传的数字按键（MouseEvent.button 的 0 / 2）不会被校验挡掉', async () => {
    await send(ws, { type: 'event', event: { type: 'mousedown', data: { x: 10, y: 20, button: 0 } } });
    await send(ws, { type: 'event', event: { type: 'contextmenu', data: { x: 50, y: 60, button: 2 } } });
    await send(ws, { type: 'event', event: { type: 'wheel', data: { deltaX: -1, deltaY: 3 } } });

    expect(handleMouseEvents).toHaveBeenCalledTimes(3);
    expect(handleMouseEvents).toHaveBeenNthCalledWith(
      1,
      'mouseDown',
      { x: 10, y: 20, button: 0 },
      page,
      ws,
      SESSION_ID,
      'event',
      undefined
    );
    expect(handleMouseEvents).toHaveBeenNthCalledWith(
      2,
      'contextMenu',
      { x: 50, y: 60, button: 2 },
      page,
      ws,
      SESSION_ID,
      'event',
      undefined
    );
    expect(handleMouseEvents).toHaveBeenNthCalledWith(
      3,
      'mouseWheel',
      { deltaX: -1, deltaY: 3 },
      page,
      ws,
      SESSION_ID,
      'event',
      undefined
    );
  });

  it('chrome-viewer 把坐标直接放在消息顶层（没有 data），照样交给处理器', async () => {
    await send(ws, { type: 'mousemove', x: 11, y: 21 });
    await send(ws, { type: 'click', x: 30, y: 40, button: 'left', clickCount: 1, ctrlKey: false });

    expect(handleMouseEvents).toHaveBeenNthCalledWith(
      1,
      'mouseMove',
      expect.objectContaining({ x: 11, y: 21 }),
      page,
      ws,
      SESSION_ID,
      'mousemove',
      undefined
    );
    expect(handleMouseEvents).toHaveBeenNthCalledWith(
      2,
      'mouseClick',
      expect.objectContaining({ x: 30, y: 40, button: 'left', clickCount: 1 }),
      page,
      ws,
      SESSION_ID,
      'click',
      undefined
    );
  });

  it('SDK / remote-control.html 把字段放在 data 里，照旧生效', async () => {
    await send(ws, { type: 'keydown', data: { key: 'c', code: 'KeyC', ctrlKey: true } });

    expect(handleMouseEvents).toHaveBeenLastCalledWith(
      'keyDown',
      { key: 'c', code: 'KeyC', ctrlKey: true },
      page,
      ws,
      SESSION_ID,
      'keydown',
      undefined
    );
  });

  it('带 requestId 的按键 / 输入：处理器拿得到 requestId，响应才能对上请求（chrome-viewer 靠它判断完成）', async () => {
    await send(ws, { type: 'keydown', data: { key: 'a', code: 'KeyA' }, requestId: 'cv-1' });
    expect(handleMouseEvents).toHaveBeenLastCalledWith(
      'keyDown',
      { key: 'a', code: 'KeyA' },
      page,
      ws,
      SESSION_ID,
      'keydown',
      'cv-1'
    );

    await send(ws, { type: 'event', event: { type: 'input', data: { value: 'hi' } }, requestId: 'cv-2' });
    expect(handleMouseEvents).toHaveBeenLastCalledWith('input', { value: 'hi' }, page, ws, SESSION_ID, 'event', 'cv-2');

    await send(ws, { type: 'event', event: { type: 'keyPress', data: { key: 'Enter' } }, requestId: 'cv-3' });
    expect(handleMouseEvents).toHaveBeenLastCalledWith(
      'keyPress',
      { key: 'Enter' },
      page,
      ws,
      SESSION_ID,
      'event',
      'cv-3'
    );
  });

  it('非法的热路径消息照旧被忽略：不交给处理器、不断连接', async () => {
    await send(ws, { type: 'click', x: 'abc', y: 20 });
    await send(ws, {
      type: 'event',
      event: { type: 'mousedown', data: { x: 1, y: 2, button: 'x'.repeat(33) } },
    });
    await send(ws, { type: 'wheel', x: 1, y: 2, deltaX: 1, deltaY: 2, clickCount: 0 });

    expect(handleMouseEvents).not.toHaveBeenCalled();
    expect(ws.close).not.toHaveBeenCalled();
  });
});
