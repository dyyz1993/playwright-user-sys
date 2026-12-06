import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createTargetHandler } from '@machine/browser-target-handlers.js';
import { buildPageHelperScripts } from '@machine/page-init-scripts.js';
import { ANTI_DETECTION_SCRIPT } from '@machine/browser-script-constants.js';

vi.mock('@shared/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

function createPage() {
  return {
    on: vi.fn(),
    isClosed: vi.fn(() => false),
    url: vi.fn(() => 'https://example.com'),
    evaluateOnNewDocument: vi.fn(async () => undefined),
    evaluate: vi.fn(async () => undefined),
    exposeFunction: vi.fn(async () => undefined),
    createCDPSession: vi.fn(async () => ({ send: vi.fn(async () => undefined) })),
    waitForFileChooser: vi.fn(async () => ({ isMultiple: () => false })),
  };
}

function makeTarget(page: ReturnType<typeof createPage>) {
  return {
    type: () => 'page',
    url: () => 'https://example.com',
    page: async () => page,
    _targetId: 'target-1',
  } as never;
}

/** 降级路径经 Page 注册的脚本（指纹关闭时只有页面辅助脚本） */
function registeredScripts(page: ReturnType<typeof createPage>): string[] {
  return page.evaluateOnNewDocument.mock.calls.map((call) => String(call[0]));
}

describe('new-tab remote cursor propagation', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reads the runtime cursor state when each page target is created', async () => {
    let cursorEnabled = false;
    const firstPage = createPage();
    const secondPage = createPage();
    const readCursorState = vi.fn(() => cursorEnabled);
    // 不传 injection = 预注入没生效，走降级路径逐条注册
    const handler = createTargetHandler('session-id', null, undefined, { shouldInjectRemoteCursor: readCursorState });

    await handler(makeTarget(firstPage));
    cursorEnabled = true;
    await handler(makeTarget(secondPage));

    expect(readCursorState).toHaveBeenCalledTimes(2);
    expect(readCursorState.mock.results.map((result) => result.value)).toEqual([false, true]);
    // 光标开关在每个页面创建时读一次，并固定进当时注册的那份脚本
    expect(registeredScripts(firstPage)).toEqual(buildPageHelperScripts('session-id', { remoteCursor: false }));
    expect(registeredScripts(secondPage)).toEqual(buildPageHelperScripts('session-id', { remoteCursor: true }));
    expect(registeredScripts(firstPage)[0]).not.toBe(registeredScripts(secondPage)[0]);
  });

  it('shows the remote cursor when no switch is wired in (original behavior)', async () => {
    const page = createPage();
    const handler = createTargetHandler('session-id', null);

    await handler(makeTarget(page));

    expect(registeredScripts(page)).toEqual(buildPageHelperScripts('session-id'));
    expect(registeredScripts(page)[0]).toBe(buildPageHelperScripts('session-id', { remoteCursor: true })[0]);
  });
});

describe('new-tab anti-detection injection', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('covers new tabs in future documents through the shared helper scripts', async () => {
    const page = createPage();
    const handler = createTargetHandler('session-id', null);

    await handler(makeTarget(page));

    const registered = registeredScripts(page);
    expect(registered).toEqual(buildPageHelperScripts('session-id'));
    expect(registered.join('\n')).toMatch(/navigator,\s*['"]webdriver['"]/);
    expect(registered.join('\n')).toMatch(/navigator,\s*['"]deviceMemory['"]/);
    expect(registered.join('\n')).toContain('enumerateDevices');
    expect(registered.join('\n')).toContain('chrome.runtime');
    // 当前文档立即补一次（about:blank 在脚本注册前就已启动）
    expect(page.evaluate).toHaveBeenCalledTimes(4);
  });

  it('keeps the anti-detection sources free of bundler helpers', () => {
    expect(ANTI_DETECTION_SCRIPT).not.toContain('__name');
    expect(ANTI_DETECTION_SCRIPT).toContain("navigator, 'webdriver'");
    for (const source of buildPageHelperScripts('session-id')) {
      expect(source).not.toContain('__name');
    }
  });
});
