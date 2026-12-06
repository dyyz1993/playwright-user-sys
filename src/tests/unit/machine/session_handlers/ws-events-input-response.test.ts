import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { WebSocket } from 'ws';

vi.mock('../../../../machine/browser.service.js', () => ({
  browserService: {
    getTransformedCoordinates: vi.fn((_sessionId: string, x: number, y: number) => ({ tx: x, ty: y })),
  },
}));

vi.mock('../../../../machine/session_handlers/events-helpers.js', () => ({
  sendResponse: vi.fn(),
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { handleMouseEvents } from '../../../../machine/session_handlers/events-mouse.js';
import { sendResponse } from '../../../../machine/session_handlers/events-helpers.js';

/**
 * chrome-viewer 的文本输入走 `event` 里的 `input`，而且是等回包的（按 requestId 对上请求）。
 * 文本其实已经打进远端页面，响应却不带 requestId 的话，界面上会在 8 秒后报"超时"。
 */
describe('handleMouseEvents 的 input 响应', () => {
  const ws = { readyState: 1 } as unknown as WebSocket;

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('只有 value：直接打进焦点元素，并回一条带 requestId 的成功响应', async () => {
    const keyboard = { type: vi.fn().mockResolvedValue(undefined) };

    await handleMouseEvents('input', { value: 'hi' }, { keyboard } as never, ws, 'session', 'event', 'cv-5');

    expect(keyboard.type).toHaveBeenCalledWith('hi', { delay: 50 });
    expect(sendResponse).toHaveBeenCalledWith(ws, 'event', { success: true }, 'cv-5');
  });

  it('既没有 value 也没有 selector：回一条带 requestId 的失败响应，而不是让客户端等到超时', async () => {
    const keyboard = { type: vi.fn() };

    await handleMouseEvents('input', {}, { keyboard } as never, ws, 'session', 'event', 'cv-4');

    expect(keyboard.type).not.toHaveBeenCalled();
    expect(sendResponse).toHaveBeenCalledWith(
      ws,
      'event',
      { success: false, error: 'input 需要 value 或 selector' },
      'cv-4'
    );
  });

  it('没带 requestId 的老客户端：响应里不带 requestId', async () => {
    const keyboard = { type: vi.fn().mockResolvedValue(undefined) };

    await handleMouseEvents('input', { value: 'hi' }, { keyboard } as never, ws, 'session', 'event');

    expect(sendResponse).toHaveBeenCalledWith(ws, 'event', { success: true }, undefined);
  });
});
