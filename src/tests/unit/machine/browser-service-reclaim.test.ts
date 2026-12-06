/**
 * 机器端：BrowserService 对空闲回收的接线（#99 / #100）
 * - 构造时把「关闭会话」函数交给空闲巡检，原因 idle_timeout
 * - reclaimIdleSessions：本机下限 SESSION_IDLE_RECLAIM_MIN_MS、SESSION_ACTIVITY_TIMEOUT=0 时禁用
 * - closeBrowser(sessionId, reason) 把原因透传给 browser-lifecycle
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const mockConfig = vi.hoisted(() => ({
  CONFIG: {
    activityReportInterval: 60_000,
    sessionActivityTimeout: 1_800_000,
    sessionTimeout: 0,
    disconnectionTimeout: 10000,
    sessionIdleReclaimMinMs: 300_000,
  },
}));

vi.mock('../../../machine/config.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../machine/config.js')>()),
  CONFIG: mockConfig.CONFIG,
  default: mockConfig.CONFIG,
}));

const patrol = vi.hoisted(() => {
  // 真实的巡检 interval 是 3 秒一次的长期定时器，测试里换成一个由测试自己收尾的假 interval
  let interval: NodeJS.Timeout | null = null;
  return {
    startActivityReporting: vi.fn(() => {
      interval = setInterval(() => {}, 60_000);
      return interval;
    }),
    stopActivityReporting: vi.fn(() => {
      if (interval) clearInterval(interval);
      interval = null;
      return null;
    }),
  };
});

vi.mock('../../../machine/browser-connection.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../machine/browser-connection.js')>()),
  startActivityReporting: patrol.startActivityReporting,
  stopActivityReporting: patrol.stopActivityReporting,
}));

const mockCloseBrowser = vi.hoisted(() => vi.fn());
vi.mock('../../../machine/browser-lifecycle.js', () => ({
  launchBrowser: vi.fn(),
  closeBrowser: mockCloseBrowser,
  closeAllBrowsers: vi.fn(),
}));

vi.mock('../../../machine/session_handlers/screenshot.js', () => ({ takeScreenshot: vi.fn(async () => undefined) }));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

import type { BrowserService } from '../../../machine/browser.service.js';
import type { LifecycleState } from '../../../machine/browser-lifecycle.js';

const T0 = 1_700_000_000_000;

let service: BrowserService;

/** 每个用例拿一个全新的单例（私有的会话 / 连接 Map 是空的） */
async function freshService(): Promise<BrowserService> {
  vi.resetModules();
  const mod = await import('../../../machine/browser.service.js');
  return mod.browserService;
}

/** 登记一个浏览器活着、客户端在 idleMs 之前接入（之后没再发消息）的会话 */
async function addIdleSession(sessionId: string, idleMs: number): Promise<void> {
  vi.setSystemTime(T0 - idleMs);
  service.setSession(sessionId, { sessionId, port: 9333 } as never);
  service.handleConnection(sessionId);
  vi.setSystemTime(T0);
}

function infoTexts(): string[] {
  return mockLogger.info.mock.calls.map((call) => call.map(String).join(' '));
}

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(T0);
  vi.clearAllMocks();
  mockCloseBrowser.mockReset();
  mockCloseBrowser.mockResolvedValue(true);
  mockConfig.CONFIG.sessionActivityTimeout = 1_800_000;
  mockConfig.CONFIG.sessionIdleReclaimMinMs = 300_000;
});

afterEach(() => {
  service.stopActivityReporting();
  vi.useRealTimers();
});

describe('BrowserService.reclaimIdleSessions（M4）', () => {
  it('BS-01: SESSION_ACTIVITY_TIMEOUT <= 0 → disabled，什么都不回收', async () => {
    mockConfig.CONFIG.sessionActivityTimeout = 0;
    service = await freshService();
    await addIdleSession('sess-a', 3_600_000);

    const result = await service.reclaimIdleSessions({ minIdleMs: 600_000, maxCount: 5 });

    expect(result).toEqual({ reclaimed: [], skipped: 0, effectiveMinIdleMs: 600_000, disabled: true });
    expect(mockCloseBrowser).not.toHaveBeenCalled();
  });

  it('BS-02: 请求阈值比本机下限小 → 按下限执行，并打 info 日志', async () => {
    service = await freshService();
    await addIdleSession('sess-short', 100_000); // 只空闲 100 秒：满足请求的 60 秒，不满足下限 300 秒
    await addIdleSession('sess-long', 400_000);

    const result = await service.reclaimIdleSessions({ minIdleMs: 60_000, maxCount: 5 });

    expect(result).toEqual({ reclaimed: ['sess-long'], skipped: 0, effectiveMinIdleMs: 300_000, disabled: false });
    expect(mockCloseBrowser).toHaveBeenCalledTimes(1);
    expect(mockCloseBrowser.mock.calls[0]?.slice(1)).toEqual(['sess-long', 'resource_pressure']);
    expect(infoTexts().some((text) => text.includes('下限') && text.includes('300000') && text.includes('60000'))).toBe(
      true
    );
  });

  it('BS-03: 请求阈值不小于本机下限 → 按请求执行，没有「按下限」日志', async () => {
    service = await freshService();
    await addIdleSession('sess-a', 500_000);
    await addIdleSession('sess-b', 700_000);

    const result = await service.reclaimIdleSessions({ minIdleMs: 600_000, maxCount: 5 });

    expect(result).toEqual({ reclaimed: ['sess-b'], skipped: 0, effectiveMinIdleMs: 600_000, disabled: false });
    expect(infoTexts().some((text) => text.includes('下限'))).toBe(false);
  });

  it('BS-04: maxCount 透传：只回收空闲最久的那一个', async () => {
    service = await freshService();
    await addIdleSession('sess-a', 500_000);
    await addIdleSession('sess-b', 700_000);

    const result = await service.reclaimIdleSessions({ minIdleMs: 300_000, maxCount: 1 });

    expect(result.reclaimed).toEqual(['sess-b']);
  });

  it('BS-05: 关闭返回 false 的会话计入 skipped', async () => {
    mockCloseBrowser.mockResolvedValue(false);
    service = await freshService();
    await addIdleSession('sess-a', 500_000);

    const result = await service.reclaimIdleSessions({ minIdleMs: 300_000, maxCount: 5 });

    expect(result).toEqual({ reclaimed: [], skipped: 1, effectiveMinIdleMs: 300_000, disabled: false });
  });
});

describe('BrowserService.listIdleSessions（M4）', () => {
  it('BS-06: 暴露空闲列表（sessionId、idleMs、connectedAt）', async () => {
    service = await freshService();
    await addIdleSession('sess-a', 120_000);
    await addIdleSession('sess-b', 5_000);

    // lastActivity 是接入那一刻（之后没再发消息），心跳原样带给管理端（issue #107）
    expect(service.listIdleSessions()).toEqual([
      { sessionId: 'sess-a', idleMs: 120_000, connectedAt: T0 - 120_000, lastActivity: T0 - 120_000 },
      { sessionId: 'sess-b', idleMs: 5_000, connectedAt: T0 - 5_000, lastActivity: T0 - 5_000 },
    ]);
  });
});

describe('BrowserService 的关闭原因透传（M3 / M2 接线）', () => {
  it('BS-07: closeBrowser(sessionId, reason) → browser-lifecycle 的 closeBrowser(state, sessionId, reason)', async () => {
    service = await freshService();

    await expect(service.closeBrowser('sess-a', 'idle_timeout')).resolves.toBe(true);

    const [state, sessionId, reason] = mockCloseBrowser.mock.calls[0] as [LifecycleState, string, string];
    expect(sessionId).toBe('sess-a');
    expect(reason).toBe('idle_timeout');
    expect(state).toBeTypeOf('object');
  });

  it('BS-08: closeBrowser(sessionId) 不带原因 → 透传 undefined', async () => {
    service = await freshService();

    await service.closeBrowser('sess-a');

    expect(mockCloseBrowser.mock.calls[0]?.slice(1)).toEqual(['sess-a', undefined]);
  });

  it('BS-09: 构造时交给空闲巡检的关闭函数带 idle_timeout，最终走到 closeBrowser(sessionId, reason)', async () => {
    service = await freshService();

    expect(patrol.startActivityReporting).toHaveBeenCalledTimes(1);
    const [, closeIdleSession] = patrol.startActivityReporting.mock.calls[0] as [
      LifecycleState,
      (sessionId: string, reason: string) => Promise<boolean>,
    ];
    await expect(closeIdleSession('sess-idle', 'idle_timeout')).resolves.toBe(true);

    expect(mockCloseBrowser.mock.calls[0]?.slice(1)).toEqual(['sess-idle', 'idle_timeout']);
  });
});
