import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import path from 'path';
import type { WebSocket } from 'ws';

vi.mock('../../../../machine/browser.service.js', () => ({
  browserService: {
    updateSessionActivity: vi.fn(),
    getTransformedCoordinates: vi.fn((_sessionId: string, x: number, y: number) => ({ tx: x, ty: y })),
    // 文件操作守卫经 getSession 判断会话是否远程；undefined = 非远程，走原路径
    getSession: () => undefined,
  },
}));

vi.mock('../../../../machine/session_handlers/events-helpers.js', () => ({
  sendNotification: vi.fn(),
  sendConfigSync: vi.fn(),
  sendResponse: vi.fn(),
  sendSessionEndedMessage: vi.fn(),
}));

vi.mock('../../../../machine/services/browser-inject.service.js', () => ({
  browserInjectService: { injectFile: vi.fn() },
}));

import { handleIncomingEventMessage } from '../../../../machine/session_handlers/events-handler.js';
import { activeEventConnections } from '../../../../machine/session_handlers/events-types.js';
import { sendResponse, sendNotification } from '../../../../machine/session_handlers/events-helpers.js';
import { browserInjectService } from '../../../../machine/services/browser-inject.service.js';
import { CONFIG } from '../../../../machine/config.js';

const mockedSendResponse = vi.mocked(sendResponse);
const mockedSendNotification = vi.mocked(sendNotification);
const mockedInjectFile = vi.mocked(browserInjectService.injectFile);

const SESSION_ID = '550e8400-e29b-41d4-a716-446655440000';

type PageMock = {
  isClosed: () => boolean;
  cdpSend: ReturnType<typeof vi.fn>;
  mouse: Record<string, ReturnType<typeof vi.fn>>;
  keyboard: Record<string, ReturnType<typeof vi.fn>>;
  $: ReturnType<typeof vi.fn>;
  goto: ReturnType<typeof vi.fn>;
};

function makePage(): PageMock {
  const cdpSend = vi.fn(async () => ({}));
  return {
    isClosed: () => false,
    cdpSend,
    mouse: {
      move: vi.fn(async () => {}),
      down: vi.fn(async () => {}),
      up: vi.fn(async () => {}),
      click: vi.fn(async () => {}),
      wheel: vi.fn(async () => {}),
    },
    keyboard: {
      down: vi.fn(async () => {}),
      up: vi.fn(async () => {}),
      press: vi.fn(async () => {}),
      type: vi.fn(async () => {}),
    },
    $: vi.fn(async () => null),
    goto: vi.fn(async () => null),
    createCDPSession: vi.fn(async () => ({ send: cdpSend })),
  };
}

function makeWs(): WebSocket {
  return { readyState: 1, close: vi.fn(), send: vi.fn() } as unknown as WebSocket;
}

function send(ws: WebSocket, message: unknown): Promise<void> {
  return handleIncomingEventMessage(ws, Buffer.from(typeof message === 'string' ? message : JSON.stringify(message)));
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

describe('/events 分发 - 热路径', () => {
  it('合法的 mousemove 会走到 page.mouse.move', async () => {
    await send(ws, { type: 'mousemove', data: { x: 10, y: 20 } });
    expect(page.mouse.move).toHaveBeenCalledTimes(1);
    expect(page.mouse.move).toHaveBeenCalledWith(10, 20, { steps: 1 });
    expect(ws.close).not.toHaveBeenCalled();
  });

  it('合法的 event 包装 keydown 会走到 page.keyboard.down', async () => {
    await send(ws, { type: 'event', event: { type: 'keydown', data: { key: 'c', code: 'KeyC' } } });
    expect(page.keyboard.down).toHaveBeenCalledWith('c');
    expect(ws.close).not.toHaveBeenCalled();
  });

  it.each([
    ['mousemove 坐标是字符串', { type: 'mousemove', data: { x: '1', y: 2 } }],
    ['mousemove 坐标越界', { type: 'mousemove', data: { x: 1000000, y: 2 } }],
    ['wheel delta 非数字', { type: 'wheel', data: { deltaX: {}, deltaY: 1 } }],
    ['click clickCount 为 0', { type: 'click', data: { x: 1, y: 2, clickCount: 0 } }],
    ['event 包装 mousemove data 是数组', { type: 'event', event: { type: 'mousemove', data: [1, 2] } }],
    ['keydown key 超长', { type: 'event', event: { type: 'keydown', data: { key: 'k'.repeat(65) } } }],
    ['keyup 修饰键非布尔', { type: 'keyup', data: { key: 'a', ctrlKey: 1 } }],
  ])('非法的 %s 被忽略：不触碰页面、不抛错、不断连接', async (_label, message) => {
    await expect(send(ws, message)).resolves.toBeUndefined();

    expect(page.mouse.move).not.toHaveBeenCalled();
    expect(page.mouse.click).not.toHaveBeenCalled();
    expect(page.mouse.wheel).not.toHaveBeenCalled();
    expect(page.keyboard.down).not.toHaveBeenCalled();
    expect(page.keyboard.up).not.toHaveBeenCalled();
    expect(mockedSendResponse).not.toHaveBeenCalled();
    expect(ws.close).not.toHaveBeenCalled();
  });

  it.each([
    ['mousedown', 0],
    ['click', 0],
    ['mouseup', 2],
  ])('旧版 viewer 的数字 button 不会被丢：%s（button: %s）照旧派发到鼠标层', async (type, button) => {
    await expect(send(ws, { type, data: { x: 10, y: 20, button } })).resolves.toBeUndefined();
    expect(ws.close).not.toHaveBeenCalled();
    // 处理函数对这几类消息本来就会回一条成功响应（不是校验失败的那条）；
    // viewer 线的回包多带一个 requestId 参数（这几类消息不带 requestId，实际传的是 undefined）
    expect(mockedSendResponse).toHaveBeenCalledWith(ws, type, { success: true }, undefined);
    // viewer 线的派发路径：左键不带修饰键的按下 / 抬起走 page.mouse；click 组合成按下 + 抬起；
    // 非左键（这里的右键 mouseup）走原生 CDP 派发，button 原样传
    if (type === 'mousedown') {
      expect(page.mouse.down).toHaveBeenCalledTimes(1);
    } else if (type === 'click') {
      expect(page.mouse.down).toHaveBeenCalledTimes(1);
      expect(page.mouse.up).toHaveBeenCalledTimes(1);
    } else {
      expect(page.cdpSend).toHaveBeenCalledWith(
        'Input.dispatchMouseEvent',
        expect.objectContaining({ type: 'mouseReleased', button: 'right' })
      );
    }
  });

  it('非法的数字 button（7）仍然被忽略：不触碰页面、不断连接', async () => {
    await expect(send(ws, { type: 'mousedown', data: { x: 10, y: 20, button: 7 } })).resolves.toBeUndefined();

    expect(page.mouse.down).not.toHaveBeenCalled();
    expect(page.mouse.click).not.toHaveBeenCalled();
    expect(ws.close).not.toHaveBeenCalled();
  });

  it('非法消息之后连接仍然可用', async () => {
    await send(ws, { type: 'mousemove', data: { x: 'bad' } });
    await send(ws, { type: 'mousemove', data: { x: 7, y: 8 } });
    expect(page.mouse.move).toHaveBeenCalledTimes(1);
    expect(page.mouse.move).toHaveBeenCalledWith(7, 8, { steps: 1 });
  });

  it('mousewheel 别名照旧映射成滚轮', async () => {
    await send(ws, { type: 'mousewheel', data: { deltaX: 1, deltaY: 2 } });
    // 滚轮走原生 CDP 派发（要带上指针位置和修饰键），不再经过 page.mouse.wheel
    expect(page.cdpSend).toHaveBeenCalledWith(
      'Input.dispatchMouseEvent',
      expect.objectContaining({ type: 'mouseWheel', deltaX: 1, deltaY: 2 })
    );
  });
});

describe('/events 分发 - 控制类', () => {
  it('injectFile 的 fileId 为 ../../etc/passwd：不找元素、不上传，回失败通知', async () => {
    await send(ws, { type: 'injectFile', fileId: '../../etc/passwd', selector: 'input[type="file"]' });
    await new Promise((resolve) => setImmediate(resolve));

    expect(page.$).not.toHaveBeenCalled();
    expect(mockedSendNotification).toHaveBeenCalledWith(ws, 'injectResult', {
      success: false,
      error: 'Invalid fileId',
    });
    expect(ws.close).not.toHaveBeenCalled();
  });

  it('fileUploadStart 的 filename 带控制字符 / totalChunks 不自洽：不建目录、回失败响应', async () => {
    await send(ws, { type: 'fileUploadStart', data: { filename: 'a\u0000b', size: 10, totalChunks: 1 } });
    await send(ws, { type: 'fileUploadStart', data: { filename: 'ok.bin', size: 10, totalChunks: 11 } });

    expect(mockedSendResponse).toHaveBeenCalledTimes(2);
    for (const call of mockedSendResponse.mock.calls) {
      expect(call[0]).toBe(ws);
      expect(call[1]).toBe('fileUploadStart');
      expect(call[2]).toEqual({ success: false, error: 'Invalid message' });
    }
    expect(ws.close).not.toHaveBeenCalled();
  });

  it('navigate 的 url 是 file:// ：不跳转、回失败响应', async () => {
    await send(ws, { type: 'navigate', data: { url: 'file:///etc/passwd' } });
    await send(ws, { type: 'navigate', data: { url: 'https://example.com' } });

    expect(page.goto).toHaveBeenCalledTimes(1);
    expect(page.goto).toHaveBeenCalledWith('https://example.com', expect.anything());
    expect(mockedSendResponse).toHaveBeenCalledWith(ws, 'navigate', { success: false, error: 'Invalid message' });
  });

  it('paste 超长：回失败响应', async () => {
    await send(ws, { type: 'paste', text: 't'.repeat(200001) });
    expect(mockedSendResponse).toHaveBeenCalledWith(ws, 'paste', { success: false, error: 'Invalid message' });
  });

  it('fileInjectInBrowser 的 selector 超长：不调用注入服务', async () => {
    await send(ws, {
      type: 'fileInjectInBrowser',
      data: { filepath: '/data/temp/s/a.pdf', selector: 's'.repeat(2049) },
    });
    expect(mockedInjectFile).not.toHaveBeenCalled();
    expect(mockedSendResponse).toHaveBeenCalledWith(ws, 'fileInjectInBrowser', {
      success: false,
      error: 'Invalid message',
    });
  });

  it('合法的 injectFile 会去页面里找文件输入框', async () => {
    const sessionDir = path.join(CONFIG.tempDir, SESSION_ID);
    fs.mkdirSync(sessionDir, { recursive: true });
    fs.writeFileSync(path.join(sessionDir, 'ok.txt'), 'hello');
    try {
      await send(ws, { type: 'injectFile', fileId: 'ok.txt', selector: 'input[type="file"]' });
      await new Promise((resolve) => setImmediate(resolve));
      expect(page.$).toHaveBeenCalledWith('input[type="file"]');
      expect(mockedSendNotification).toHaveBeenLastCalledWith(ws, 'injectResult', {
        success: false,
        error: 'No file input found',
      });
    } finally {
      fs.rmSync(sessionDir, { recursive: true, force: true });
    }
  });

  it('tab 的 action 非法：忽略，不抛错', async () => {
    await expect(send(ws, { type: 'tab', action: 'explode' })).resolves.toBeUndefined();
    expect(ws.close).not.toHaveBeenCalled();
  });

  it('未知 type：沿用原来的 Unhandled 响应', async () => {
    await send(ws, { type: 'no-such-type' });
    expect(mockedSendResponse).toHaveBeenCalledWith(ws, 'no-such-type', {
      success: false,
      error: 'Unhandled event type: no-such-type',
    });
  });

  it('paste 缺少 text：沿用 handlePaste 原来的错误文案', async () => {
    await send(ws, { type: 'paste' });
    // 第 4 个参数是请求关联 id：没带 requestId 时为 undefined
    expect(mockedSendResponse).toHaveBeenCalledWith(
      ws,
      'paste',
      expect.objectContaining({ success: false, error: expect.stringContaining('缺少 text') }),
      undefined
    );
  });

  it('不是 JSON / 不是对象：回 Malformed，不断连接', async () => {
    await send(ws, 'not json');
    await send(ws, '[1,2]');
    expect(mockedSendResponse).toHaveBeenCalledTimes(2);
    expect(mockedSendResponse).toHaveBeenLastCalledWith(ws, 'unknown', { success: false, error: 'Malformed message' });
    expect(ws.close).not.toHaveBeenCalled();
  });
});
