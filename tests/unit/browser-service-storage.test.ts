/**
 * 机器端启动浏览器时对 storageState / userDataDir 的处理（单元测试，不起真实浏览器）
 *
 * 这段逻辑现在在 src/machine/browser-lifecycle.ts 的 launchBrowser 里：
 * - storageState（对象）直接喂给首页：cookies 走 page.setCookie，origins 逐个 page.goto 后写 localStorage
 * - storageStatePath 指的是机器上的文件，必须位于数据目录或系统临时目录内，内容要过 storageStateFileSchema
 * - userDataDir 不再接受调用方传入，只由 userId / sessionId 推导（关闭会话时会对它递归删除）
 *
 * 以前这份测试调的是 browserService.convertPuppeteerOptions，那个方法在 browser.service 拆分时已经不在了。
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'fs';
import { join } from 'path';
import { tmpdir } from 'os';
import vm from 'vm';
import type { BrowserLaunchOptions } from '../../src/machine/types.js';

const paths = vi.hoisted(() => ({ tempDir: '', userDataRoot: '' }));

// 用 getter：目录是每个用例在 beforeEach 里才定下来的，模块在文件加载时就已经导入了
vi.mock('../../src/machine/config.js', () => {
  const CONFIG = {
    maxSessions: 10,
    sessionTimeout: 0,
    chromePath: '/mock/chrome/path',
    get dataDir() {
      return paths.tempDir;
    },
  };
  const machineEnv = {
    get USER_DATA_DIR() {
      return paths.userDataRoot;
    },
  };
  return { CONFIG, default: CONFIG, machineEnv };
});

vi.mock('../../src/machine/browser-connection.js', () => ({
  scheduleConnectTimeout: vi.fn(),
  clearConnectTimer: vi.fn(),
}));

vi.mock('../../src/machine/browser-target-handlers.js', () => ({
  attachPageInitHandlers: vi.fn(async () => undefined),
  handleTargetChangeHandler: vi.fn(),
  createDisconnectHandler: vi.fn(() => vi.fn()),
}));

vi.mock('../../src/machine/browser-pid-registry.js', () => ({
  recordBrowserPid: vi.fn(() => true),
  removeBrowserPid: vi.fn(),
}));

const mockLaunch = vi.hoisted(() => vi.fn());
// 外部 CJS 依赖：源码按 `import x from 'mod'` 后再取 `x.default`，mock 要多包一层 default
vi.mock('puppeteer-extra', () => ({ default: { default: { launch: mockLaunch } }, launch: mockLaunch }));

vi.mock('proxy-chain', () => ({
  default: {
    default: { anonymizeProxy: vi.fn(async (url: string) => url) },
    anonymizeProxy: vi.fn(async (url: string) => url),
  },
}));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

import { launchBrowser, type LifecycleState } from '../../src/machine/browser-lifecycle.js';
import { calculateUserDataDir } from '../../src/machine/browser-utils.js';

const launch = mockLaunch;

let tempDir: string;
let state: LifecycleState;
let page: {
  setCookie: ReturnType<typeof vi.fn>;
  goto: ReturnType<typeof vi.fn>;
  evaluate: ReturnType<typeof vi.fn>;
  evaluateOnNewDocument: ReturnType<typeof vi.fn>;
  setViewport: ReturnType<typeof vi.fn>;
  exposeFunction: ReturnType<typeof vi.fn>;
  // launchBrowser 会调 primaryPage?.target() 取 _targetId 当 activePageId
  target: ReturnType<typeof vi.fn>;
};
let localStorage: Map<string, string>;

/** 取出 launch 收到的启动参数 */
function launchArgs(): string[] {
  return launch.mock.calls[0]?.[0]?.args ?? [];
}

function argValue(prefix: string): string | undefined {
  return launchArgs().find((arg) => arg.startsWith(prefix));
}

async function launchSession(options: BrowserLaunchOptions): Promise<void> {
  await launchBrowser(state, 'sess-storage', { fingerprintOptions: { enabled: false }, ...options });
}

beforeEach(() => {
  vi.clearAllMocks();
  tempDir = join(tmpdir(), `browser-service-test-${process.pid}-${Date.now()}`);
  paths.tempDir = tempDir;
  paths.userDataRoot = join(tempDir, 'user-data');
  mkdirSync(tempDir, { recursive: true });
  localStorage = new Map();

  page = {
    setCookie: vi.fn(async () => undefined),
    goto: vi.fn(async () => undefined),
    evaluateOnNewDocument: vi.fn(async () => undefined),
    setViewport: vi.fn(async () => undefined),
    exposeFunction: vi.fn(async () => undefined),
    target: vi.fn(() => ({ _targetId: 'mock-page-target' })),
    evaluate: vi.fn(async (fn: unknown, ...args: unknown[]) => {
      // launchBrowser 写 localStorage 的方式是 page.evaluate((items) => localStorage.setItem(...), items)：
      // 这里把回调放进一个带假 localStorage 的上下文里真跑一遍，记下写了什么
      if (typeof fn !== 'function' || args.length === 0) return undefined;
      const storage = {
        setItem: (key: string, value: string) => void localStorage.set(key, value),
      };
      const callback = vm.runInNewContext(`(${fn.toString()})`, { localStorage: storage }) as (...a: unknown[]) => void;
      return callback(...args);
    }),
  };

  launch.mockResolvedValue({
    pages: async () => [page],
    process: () => ({ pid: 4242 }),
    on: vi.fn(),
    wsEndpoint: () => 'ws://127.0.0.1:9333/devtools/browser/test',
    close: vi.fn(async () => undefined),
  } as never);

  state = {
    sessions: new Map(),
    connections: new Map(),
    disconnectionTimers: new Map(),
    connectTimers: new Map(),
    userSharedBrowsers: new Map(),
    closingSessions: new Map(),
    emit: vi.fn(() => true),
    takeScreenshot: vi.fn(async () => undefined),
    closeBrowser: vi.fn(async () => true),
  } as unknown as LifecycleState;
});

afterEach(() => {
  if (existsSync(tempDir)) {
    rmSync(tempDir, { recursive: true, force: true });
  }
});

describe('launchBrowser 对 storageState 的处理', () => {
  it('storageStatePath 参数：从机器上的文件读出 cookies，喂给首页', async () => {
    const storageStatePath = join(tempDir, 'storage-state.json');
    writeFileSync(
      storageStatePath,
      JSON.stringify({
        cookies: [
          {
            name: 'testCookie',
            value: 'testValue123',
            domain: 'example.com',
            path: '/',
            expires: Date.now() + 3600000,
            httpOnly: false,
            secure: false,
            sameSite: 'Lax',
          },
        ],
      })
    );

    await launchSession({ storageStatePath });

    expect(launch).toHaveBeenCalledTimes(1);
    expect(page.setCookie).toHaveBeenCalledTimes(1);
    expect(page.setCookie.mock.calls[0]?.[0]).toMatchObject({
      name: 'testCookie',
      value: 'testValue123',
      domain: 'example.com',
    });
    expect(page.goto).not.toHaveBeenCalled();
  });

  it('storageStatePath 同时给了 storageState 对象：以对象为准，不去读文件', async () => {
    const storageStatePath = join(tempDir, 'storage-state.json');
    writeFileSync(
      storageStatePath,
      JSON.stringify({ cookies: [{ name: 'fromFile', value: 'f', domain: 'a.com', path: '/' }] })
    );

    await launchSession({
      storageStatePath,
      storageState: { cookies: [{ name: 'fromObject', value: 'o', domain: 'b.com', path: '/' }] },
    });

    expect(page.setCookie).toHaveBeenCalledTimes(1);
    expect(page.setCookie.mock.calls[0]?.[0]).toMatchObject({ name: 'fromObject' });
  });

  it('storageStatePath 指向数据目录 / 系统临时目录之外：拒绝，不注入任何 cookie，会话照常启动', async () => {
    // os.tmpdir() 本身就是放行根目录，所以用 cwd 下的文件来构造「根目录之外」
    const outside = join(process.cwd(), 'outside-roots-storage-state.json');
    writeFileSync(outside, JSON.stringify({ cookies: [{ name: 'evil', value: 'e', domain: 'c.com', path: '/' }] }));
    try {
      await launchSession({ storageStatePath: outside });

      expect(page.setCookie).not.toHaveBeenCalled();
      expect(state.sessions.has('sess-storage')).toBe(true);
      expect(mockLogger.error.mock.calls.some((call) => String(call[0]).includes('处理 storageState 时出错'))).toBe(
        true
      );
    } finally {
      rmSync(outside, { force: true });
    }
  });

  it('storageStatePath 指向的文件内容不合法：拒绝，不注入 cookie', async () => {
    const storageStatePath = join(tempDir, 'bad-state.json');
    writeFileSync(
      storageStatePath,
      JSON.stringify({ cookies: [{ name: '', value: 'v', domain: 'd.com', path: '/' }] })
    );

    await launchSession({ storageStatePath });

    expect(page.setCookie).not.toHaveBeenCalled();
    expect(state.sessions.has('sess-storage')).toBe(true);
  });

  it('包含 origins 的 storageState：逐个 origin 打开页面并写 localStorage', async () => {
    await launchSession({
      storageState: {
        origins: [
          {
            origin: 'https://example.com',
            localStorage: [
              { name: 'sessionToken', value: 'abc123xyz' },
              { name: 'userPreference', value: '{"theme":"dark"}' },
            ],
          },
        ],
      },
    });

    expect(page.goto).toHaveBeenCalledTimes(1);
    expect(page.goto).toHaveBeenCalledWith('https://example.com', { waitUntil: 'domcontentloaded', timeout: 10000 });
    expect(localStorage.get('sessionToken')).toBe('abc123xyz');
    expect(localStorage.get('userPreference')).toBe('{"theme":"dark"}');
    expect(page.setCookie).not.toHaveBeenCalled();
  });

  it('包含 cookies 和 origins 的完整 storageState：cookie 和 localStorage 都被设置', async () => {
    await launchSession({
      storageState: {
        cookies: [
          {
            name: 'sessionCookie',
            value: 'sessionValue',
            domain: '.example.com',
            path: '/',
            expires: Date.now() + 86400000,
            httpOnly: true,
            secure: true,
            sameSite: 'Strict',
          },
        ],
        origins: [{ origin: 'https://example.com', localStorage: [{ name: 'authToken', value: 'token123' }] }],
      },
    });

    expect(page.setCookie).toHaveBeenCalledTimes(1);
    expect(page.setCookie.mock.calls[0]?.[0]).toMatchObject({ name: 'sessionCookie', sameSite: 'Strict' });
    expect(page.goto).toHaveBeenCalledWith('https://example.com', { waitUntil: 'domcontentloaded', timeout: 10000 });
    expect(localStorage.get('authToken')).toBe('token123');
  });

  it('不给 storageState：不碰 cookie 和 localStorage', async () => {
    await launchSession({});

    expect(page.setCookie).not.toHaveBeenCalled();
    expect(page.goto).not.toHaveBeenCalled();
    expect(localStorage.size).toBe(0);
  });
});

describe('launchBrowser 对 userDataDir 的处理', () => {
  it('userDataDir 参数：调用方给的路径不采用，启动参数里是按 userId / sessionId 推导出的目录', async () => {
    const callerDir = join(tempDir, 'chrome-profile');

    await launchSession({ userId: 7, userDataDir: callerDir });

    expect(argValue('--user-data-dir=')).toBe(`--user-data-dir=${calculateUserDataDir(7, 'sess-storage')}`);
    expect(argValue('--user-data-dir=')).not.toContain(callerDir);
    expect(state.sessions.get('sess-storage')?.userDataDir).toBe(calculateUserDataDir(7, 'sess-storage'));
    expect(existsSync(callerDir)).toBe(false);
  });

  it('共享数据的会话：用户数据目录按 userId 推导到 shared 目录', async () => {
    await launchSession({ userId: 7, sharedUserData: true });

    expect(argValue('--user-data-dir=')).toBe(`--user-data-dir=${calculateUserDataDir(7, 'sess-storage', true)}`);
    expect(argValue('--user-data-dir=')).toMatch(/7\/shared$/);
  });

  it('多个参数一起给：viewport、userAgent 都生效', async () => {
    const viewport = { width: 1920, height: 1080 };

    await launchSession({ viewport, userAgent: 'TestBrowser/1.0' });

    expect(argValue('--user-agent=')).toBe('--user-agent=TestBrowser/1.0');
    expect(argValue('--window-size=')).toBe('--window-size=1920,1080');
    expect(launch.mock.calls[0]?.[0]?.defaultViewport).toEqual({ width: 1920, height: 1080, deviceScaleFactor: 1 });
    expect(page.setViewport).toHaveBeenCalledWith(viewport);
  });
});
