/**
 * 机器端：keyPress 带修饰键时要按组合键。
 * 以前同一个 switch 里的 keyDown 会把 ctrlKey/metaKey/shiftKey/altKey 拼进组合键，
 * keyPress 却直接 page.keyboard.press(data.key)，客户端发 Ctrl+A 到远端变成裸的 a。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { WebSocket } from 'ws';
import type { Page } from 'puppeteer-core';

const mockBrowserService = vi.hoisted(() => ({
  getTransformedCoordinates: vi.fn(),
}));

vi.mock('../../../machine/browser.service.js', () => ({ browserService: mockBrowserService }));

vi.mock('../../../machine/session_handlers/events-helpers.js', () => ({
  sendNotification: vi.fn(),
  sendConfigSync: vi.fn(),
  sendResponse: vi.fn(),
  sendSessionEndedMessage: vi.fn(),
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { handleMouseEvents } from '../../../machine/session_handlers/events-mouse.js';

function makePage() {
  return {
    keyboard: {
      down: vi.fn(),
      up: vi.fn(),
      press: vi.fn(),
      type: vi.fn(),
    },
  } as unknown as Page & {
    keyboard: {
      down: ReturnType<typeof vi.fn>;
      up: ReturnType<typeof vi.fn>;
      press: ReturnType<typeof vi.fn>;
      type: ReturnType<typeof vi.fn>;
    };
  };
}

function makeWs(): WebSocket {
  return { send: vi.fn() } as unknown as WebSocket;
}

async function sendKey(eventType: string, data: Record<string, unknown>, page: Page): Promise<void> {
  await handleMouseEvents(eventType, data, page, makeWs(), 'session-key', 'req-1');
}

describe('keyPress / keyDown 的修饰键处理', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('KP-1: keyPress 带 ctrlKey → 按组合键 Control+a，不按裸的 a', async () => {
    const page = makePage();
    await sendKey('keyPress', { key: 'a', ctrlKey: true }, page);
    expect(page.keyboard.press).toHaveBeenCalledTimes(1);
    expect(page.keyboard.press).toHaveBeenCalledWith('Control+a');
    expect(page.keyboard.down).not.toHaveBeenCalled();
    expect(page.keyboard.up).not.toHaveBeenCalled();
  });

  it('KP-2: keyPress 带 ctrlKey+shiftKey → 按组合键 Control+Shift+a（顺序同 keyDown 的拼法）', async () => {
    const page = makePage();
    await sendKey('keyPress', { key: 'a', ctrlKey: true, shiftKey: true }, page);
    expect(page.keyboard.press).toHaveBeenCalledWith('Control+Shift+a');
  });

  it('KP-3: keyPress 带 metaKey → meta 映射成 Control，按 Control+a', async () => {
    const page = makePage();
    await sendKey('keyPress', { key: 'a', metaKey: true }, page);
    expect(page.keyboard.press).toHaveBeenCalledWith('Control+a');
  });

  it('KP-4: keyPress 不带修饰键 → 行为不变，只按 data.key', async () => {
    const page = makePage();
    await sendKey('keyPress', { key: 'a' }, page);
    expect(page.keyboard.press).toHaveBeenCalledTimes(1);
    expect(page.keyboard.press).toHaveBeenCalledWith('a');
    expect(page.keyboard.down).not.toHaveBeenCalled();
    expect(page.keyboard.up).not.toHaveBeenCalled();
  });

  // 这份单测来自上游。上游的 keyDown 是按单个组合键字符串 press('Control+a')；
  // 本地的 keyDown 一直是「修饰键按下 → 主键按下」两步（keyUp 时再松开），意图相同，断言按本地的写法
  it('KD-1: keyDown 带修饰键的行为不受本次改动影响 → 先按住 Control，再按下 a', async () => {
    const page = makePage();
    await sendKey('keyDown', { key: 'a', ctrlKey: true }, page);
    expect(page.keyboard.press).not.toHaveBeenCalled();
    expect(page.keyboard.down.mock.calls.map((call) => call[0])).toEqual(['Control', 'a']);
  });

  it('KD-2: keyDown 不带修饰键的行为不受本次改动影响 → keyboard.down(data.key)', async () => {
    const page = makePage();
    await sendKey('keyDown', { key: 'a' }, page);
    expect(page.keyboard.down).toHaveBeenCalledTimes(1);
    expect(page.keyboard.down).toHaveBeenCalledWith('a');
    expect(page.keyboard.press).not.toHaveBeenCalled();
  });
});
