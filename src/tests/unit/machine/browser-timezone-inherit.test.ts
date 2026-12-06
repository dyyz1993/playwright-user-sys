import { describe, it, expect, vi, beforeEach } from 'vitest';

// 这里验证的是"时区覆写有没有在新页面上生效、时机对不对"，脚本内容与 CDP 细节都用桩
vi.mock('@machine/page-init-scripts.js', () => ({
  registerPageHelperScriptsOnPage: vi.fn(async () => {}),
  applyPagePatchesToCurrentDocument: vi.fn(async () => {}),
  buildPageHelperScripts: vi.fn(() => ['HELPER']),
  focusBridgeName: vi.fn(() => 'focusBridge'),
}));

vi.mock('@machine/session_handlers/page-inject.js', () => ({
  exposeFocusBridge: vi.fn(async () => {}),
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import {
  attachPageInitHandlers,
  createTargetHandler,
  setupBrowserLevelPreInjection,
} from '@machine/browser-target-handlers.js';
import { registerPageHelperScriptsOnPage } from '@machine/page-init-scripts.js';

const FP = { fingerprint: { navigator: { platform: 'Win32' } } } as never;
const TZ = 'Asia/Shanghai';

function makeBrowserMocks() {
  const child = { send: vi.fn(async () => ({})), on: vi.fn() };
  const browserCDP = {
    on: vi.fn(),
    send: vi.fn(async (method: string) => (method === 'Target.getTargets' ? { targetInfos: [] } : {})),
    connection: vi.fn(() => ({ session: () => child })),
  };
  const browser = {
    target: () => ({ createCDPSession: vi.fn(async () => browserCDP) }),
    on: vi.fn(),
  };
  return { browser, browserCDP, child };
}

function attachedHandler(browserCDP: { on: ReturnType<typeof vi.fn> }): (_event: unknown) => void {
  const call = browserCDP.on.mock.calls.find((c) => c[0] === 'Target.attachedToTarget');
  if (!call) throw new Error('attachedToTarget 监听器未注册');
  return call[1] as (_event: unknown) => void;
}

function sendOrder(child: { send: ReturnType<typeof vi.fn> }, method: string): number | undefined {
  const index = child.send.mock.calls.findIndex((c) => c[0] === method);
  return index === -1 ? undefined : child.send.mock.invocationCallOrder[index];
}

async function settle() {
  await new Promise((r) => setTimeout(r, 20));
}

describe('新页面的时区继承（issue #64 第 3 条）', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('目标附加时先设时区再放行：Emulation.setTimezoneOverride 早于 Runtime.runIfWaitingForDebugger', async () => {
    const { browser, browserCDP, child } = makeBrowserMocks();
    const injection = { preInjected: false, registered: new Set<string>() };
    await setupBrowserLevelPreInjection(browser as never, FP, 's1', injection, { timezone: TZ });
    attachedHandler(browserCDP)({
      sessionId: 'sess-1',
      targetInfo: { type: 'page', targetId: 't1' },
      waitingForDebugger: true,
    });
    await settle();

    expect(child.send).toHaveBeenCalledWith('Emulation.setTimezoneOverride', { timezoneId: TZ });
    const timezoneOrder = sendOrder(child, 'Emulation.setTimezoneOverride');
    const resumeOrder = sendOrder(child, 'Runtime.runIfWaitingForDebugger');
    expect(timezoneOrder).toBeDefined();
    expect(resumeOrder).toBeDefined();
    expect(timezoneOrder as number).toBeLessThan(resumeOrder as number);
  });

  it('会话没设时区就不发时区覆写', async () => {
    const { browser, browserCDP, child } = makeBrowserMocks();
    const injection = { preInjected: false, registered: new Set<string>() };
    await setupBrowserLevelPreInjection(browser as never, FP, 's1', injection);
    attachedHandler(browserCDP)({
      sessionId: 'sess-1',
      targetInfo: { type: 'page', targetId: 't1' },
      waitingForDebugger: true,
    });
    await settle();

    expect(child.send).not.toHaveBeenCalledWith('Emulation.setTimezoneOverride', expect.anything());
  });

  it('非 page 类型的 target 不设时区', async () => {
    const { browser, browserCDP, child } = makeBrowserMocks();
    const injection = { preInjected: false, registered: new Set<string>() };
    await setupBrowserLevelPreInjection(browser as never, FP, 's1', injection, { timezone: TZ });
    attachedHandler(browserCDP)({
      sessionId: 'sess-1',
      targetInfo: { type: 'iframe', targetId: 't1' },
      waitingForDebugger: true,
    });
    await settle();

    expect(child.send).not.toHaveBeenCalled();
  });

  it('降级路径（targetcreated 处理器）也会给新页面设时区', async () => {
    const page = {
      on: vi.fn(),
      isClosed: vi.fn(() => false),
      url: vi.fn(() => 'about:blank'),
      emulateTimezone: vi.fn(async () => {}),
      createCDPSession: vi.fn(async () => ({ send: vi.fn(async () => ({})) })),
    };
    const handler = createTargetHandler('s1', null, undefined, { timezone: TZ });
    await handler({ type: () => 'page', url: () => 'about:blank', page: vi.fn(async () => page) } as never);

    expect(page.emulateTimezone).toHaveBeenCalledWith(TZ);
    expect(registerPageHelperScriptsOnPage).toHaveBeenCalledWith(page, 's1', { remoteCursor: true });
  });

  it('降级路径：时区设置失败只记日志，不影响后面的初始化', async () => {
    const page = {
      on: vi.fn(),
      isClosed: vi.fn(() => false),
      url: vi.fn(() => 'about:blank'),
      emulateTimezone: vi.fn(async () => {
        throw new Error('Timezone API is not available');
      }),
      createCDPSession: vi.fn(async () => ({ send: vi.fn(async () => ({})) })),
    };
    const handler = createTargetHandler('s1', null, undefined, { timezone: TZ });
    await handler({ type: () => 'page', url: () => 'about:blank', page: vi.fn(async () => page) } as never);

    expect(registerPageHelperScriptsOnPage).toHaveBeenCalledWith(page, 's1', { remoteCursor: true });
  });

  it('attachPageInitHandlers 把时区同时交给两条路径', async () => {
    const { browser } = makeBrowserMocks();
    const injection = await attachPageInitHandlers(browser as never, 's1', null, { timezone: TZ });

    expect(injection.preInjected).toBe(true);
    const targetcreated = (browser.on as ReturnType<typeof vi.fn>).mock.calls.find((c) => c[0] === 'targetcreated');
    expect(targetcreated).toBeDefined();
    const page = {
      on: vi.fn(),
      isClosed: vi.fn(() => false),
      url: vi.fn(() => 'about:blank'),
      emulateTimezone: vi.fn(async () => {}),
      createCDPSession: vi.fn(async () => ({ send: vi.fn(async () => ({})) })),
    };
    await (targetcreated?.[1] as (_target: unknown) => Promise<void>)({
      type: () => 'page',
      url: () => 'about:blank',
      page: vi.fn(async () => page),
    });
    expect(page.emulateTimezone).toHaveBeenCalledWith(TZ);
  });
});
