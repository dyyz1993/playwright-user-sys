/**
 * 云端会话的截图改 WebP（PR-4）。
 *
 * 云端会话到网关之间的 CDP 连接下行吞吐只有几 KB/s，jpeg80 一张 61KB 要 11 秒才传完；
 * WebP 同尺寸字节约为一半。所以：
 * - 云端会话（ScreenshotContext.isRemoteSession）：page.screenshot 收到 type webp +
 *   配置的质量（REMOTE_SCREENSHOT_QUALITY，默认 50），文件名后缀 .webp；尺寸不缩（仍有 clip）
 * - 本地会话保持原样：jpeg 80、.jpeg
 * - 页面未就绪的占位图（1×1 GIF）分支不变
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fsp from 'fs/promises';

// 文件名里的 uuid 定住：断言直接写完整文件名。config.ts 也用 uuid（MACHINE_ID 兜底），受同一 mock，无害
vi.mock('uuid', () => ({ v4: () => 'fixed-uuid' }));

import { takeScreenshot } from '../../../../machine/session_handlers/screenshot.js';
import { browserService } from '../../../../machine/browser.service.js';
import { machineEnv, parseMachineEnv } from '../../../../machine/config.js';
import type { Page } from 'puppeteer-core';

function makePage(viewport?: { width: number; height: number }) {
  const screenshot = vi.fn(async () => Buffer.from('fake-image-bytes'));
  const page = {
    viewport: () => viewport ?? null,
    screenshot,
  };
  return { page: page as unknown as Page, screenshot };
}

function makeCtx(isRemote: boolean, page: Page | null) {
  return {
    getSessionPage: async () => page,
    emit: vi.fn(() => true),
    isRemoteSession: () => isRemote,
  };
}

describe('takeScreenshot —— 云端会话截图改 WebP', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(fsp, 'mkdir').mockResolvedValue(undefined);
    vi.spyOn(fsp, 'writeFile').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('云端会话：page.screenshot 收到 webp 和配置的质量，文件名 .webp', async () => {
    const { page, screenshot } = makePage({ width: 1280, height: 800 });
    const onResult = vi.fn();

    const url = await takeScreenshot(makeCtx(true, page), 'sess-remote', onResult);

    expect(screenshot).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'webp', quality: machineEnv.REMOTE_SCREENSHOT_QUALITY })
    );
    expect(url).toBe('/screenshots/sess-remote-fixed-uuid.webp');
    expect(onResult).toHaveBeenCalledWith('/screenshots/sess-remote-fixed-uuid.webp');
  });

  it('云端会话尺寸不缩：超大视口仍按 clampScreenshotSize 裁剪（clip 存在，type 仍是 webp）', async () => {
    const { page, screenshot } = makePage({ width: 2560, height: 1200 });

    await takeScreenshot(makeCtx(true, page), 'sess-remote', vi.fn());

    const options = screenshot.mock.calls[0]?.[0] as { type: string; clip?: unknown };
    expect(options.type).toBe('webp');
    expect(options.clip).toEqual({ x: 0, y: 0, width: 1920, height: 900 });
  });

  it('云端会话页面未就绪：仍写 1×1 GIF 占位图，文件名 .webp（占位分支不变）', async () => {
    const writeSpy = vi.spyOn(fsp, 'writeFile');

    const url = await takeScreenshot(makeCtx(true, null), 'sess-remote', vi.fn());

    expect(url).toBe('/screenshots/sess-remote-fixed-uuid.webp');
    const [, placeholder] = writeSpy.mock.calls[0] as unknown as [string, Buffer];
    expect(placeholder.subarray(0, 3).toString('ascii')).toBe('GIF');
  });
});

describe('takeScreenshot —— 本地会话保持原样', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.spyOn(fsp, 'mkdir').mockResolvedValue(undefined);
    vi.spyOn(fsp, 'writeFile').mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('本地会话：仍是 jpeg 80、文件名 .jpeg', async () => {
    const { page, screenshot } = makePage({ width: 1280, height: 800 });

    const url = await takeScreenshot(makeCtx(false, page), 'sess-local', vi.fn());

    expect(screenshot).toHaveBeenCalledWith(expect.objectContaining({ type: 'jpeg', quality: 80 }));
    expect(url).toBe('/screenshots/sess-local-fixed-uuid.jpeg');
  });

  it('本地会话页面未就绪：占位 GIF 写进 .jpeg 文件（原样）', async () => {
    const writeSpy = vi.spyOn(fsp, 'writeFile');

    const url = await takeScreenshot(makeCtx(false, null), 'sess-local', vi.fn());

    expect(url).toBe('/screenshots/sess-local-fixed-uuid.jpeg');
    const [, placeholder] = writeSpy.mock.calls[0] as unknown as [string, Buffer];
    expect(placeholder.subarray(0, 3).toString('ascii')).toBe('GIF');
  });
});

describe('browserService.isRemoteSession', () => {
  const REMOTE_SESSION_ID = 'isremote-remote-session';
  const LOCAL_SESSION_ID = 'isremote-local-session';

  function baseSessionInfo() {
    return {
      port: 9222,
      browser: {} as never,
      path: '/devtools/browser/test',
      lastActivity: Date.now(),
      startTime: Date.now(),
      wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/test',
      config: { fps: 30 },
    };
  }

  afterEach(() => {
    browserService.deleteSession(REMOTE_SESSION_ID);
    browserService.deleteSession(LOCAL_SESSION_ID);
  });

  it('会话记录带 remote（SessionRemoteInfo）→ true', () => {
    browserService.setSession(REMOTE_SESSION_ID, {
      ...baseSessionInfo(),
      remote: {
        provider: 'cloudflare',
        upstreamWs: 'wss://upstream.example',
        connectedAt: Date.now(),
        createRequestedAt: Date.now(),
      },
    });
    expect(browserService.isRemoteSession(REMOTE_SESSION_ID)).toBe(true);
  });

  it('会话记录不带 remote / 会话不存在 → false', () => {
    browserService.setSession(LOCAL_SESSION_ID, baseSessionInfo());
    expect(browserService.isRemoteSession(LOCAL_SESSION_ID)).toBe(false);
    expect(browserService.isRemoteSession('no-such-session')).toBe(false);
  });
});

describe('REMOTE_SCREENSHOT_QUALITY 的解析（machineEnv schema）', () => {
  it('合法值生效；空串当没设、没设用默认 50', () => {
    expect(parseMachineEnv({ REMOTE_SCREENSHOT_QUALITY: '65' }).REMOTE_SCREENSHOT_QUALITY).toBe(65);
    expect(parseMachineEnv({ REMOTE_SCREENSHOT_QUALITY: '1' }).REMOTE_SCREENSHOT_QUALITY).toBe(1);
    expect(parseMachineEnv({ REMOTE_SCREENSHOT_QUALITY: '100' }).REMOTE_SCREENSHOT_QUALITY).toBe(100);
    expect(parseMachineEnv({ REMOTE_SCREENSHOT_QUALITY: '' }).REMOTE_SCREENSHOT_QUALITY).toBe(50);
    expect(parseMachineEnv({}).REMOTE_SCREENSHOT_QUALITY).toBe(50);
  });

  it('越界 / 非整数 / 非数字：解析失败（机器端启动即报错，不带着坏值上线）', () => {
    expect(() => parseMachineEnv({ REMOTE_SCREENSHOT_QUALITY: '0' })).toThrow();
    expect(() => parseMachineEnv({ REMOTE_SCREENSHOT_QUALITY: '101' })).toThrow();
    expect(() => parseMachineEnv({ REMOTE_SCREENSHOT_QUALITY: '3.5' })).toThrow();
    expect(() => parseMachineEnv({ REMOTE_SCREENSHOT_QUALITY: 'abc' })).toThrow();
  });
});
