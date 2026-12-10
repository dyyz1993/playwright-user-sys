/**
 * Browserless 远程浏览器 provider（PR-3）单元测试。
 * 这家没有创建 / 关闭 / 列表 API，全靠拼 ws 直连地址，所以测的是：
 * - 地址拼接（默认主机 / 配置主机 / 协议前缀剥离 / token 与 timeout 查询参数）
 * - providerSessionId 是 uuid
 * - 关闭是空操作（不发任何请求），只做本地记账
 * - 并发上限与当日预算
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import {
  BrowserlessRemoteBrowserProvider,
  BROWSERLESS_DEFAULT_HOST,
  normalizeBrowserlessHost,
} from '../../../../../machine/remote-browser/providers/browserless.js';

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

const FAKE_KEY = 'fake-browserless-token';
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

function makeProvider(overrides: Partial<ConstructorParameters<typeof BrowserlessRemoteBrowserProvider>[0]> = {}) {
  return new BrowserlessRemoteBrowserProvider({
    name: 'bl-main',
    apiKey: FAKE_KEY,
    maxConcurrent: 2,
    ...overrides,
  });
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('createSession（拼地址）', () => {
  it('默认主机：wss://production-sfo.browserless.io/chromium?token=…&timeout=…，providerSessionId 是 uuid', () => {
    const provider = makeProvider();
    expect(provider.createSession({ sessionId: 's1' })).resolves.toEqual({
      wsEndpoint: `wss://${BROWSERLESS_DEFAULT_HOST}/chromium?token=${FAKE_KEY}&timeout=600000`,
      // providerSessionId 动态生成，单独断言
      providerSessionId: expect.any(String),
    });
  });

  it('providerSessionId 是 uuid（这家自己生成，厂商没有会话 id）', async () => {
    const provider = makeProvider();
    const session = await provider.createSession({ sessionId: 's1' });
    expect(session.providerSessionId).toMatch(UUID_RE);
    expect(provider.activeCount()).toBe(1);
  });

  it('timeout 查询参数来自 maxSessionSeconds × 1000（毫秒）', async () => {
    const provider = makeProvider({ maxSessionSeconds: 90 });
    const session = await provider.createSession({ sessionId: 's1' });
    expect(session.wsEndpoint).toContain('&timeout=90000');
  });

  it('host 可覆盖（含协议前缀 / 尾斜杠时剥掉）', async () => {
    const provider = makeProvider({ host: 'https://sfo.browserless.io/' });
    const session = await provider.createSession({ sessionId: 's1' });
    expect(session.wsEndpoint).toBe(`wss://sfo.browserless.io/chromium?token=${FAKE_KEY}&timeout=600000`);
  });

  it('含 token 的 ws 地址绝不进日志', async () => {
    const provider = makeProvider();
    await provider.createSession({ sessionId: 's1' });
    const logText = JSON.stringify([
      mockLogger.info.mock.calls,
      mockLogger.warn.mock.calls,
      mockLogger.error.mock.calls,
    ]);
    expect(logText).not.toContain(FAKE_KEY);
    expect(logText).not.toContain('wss://');
    expect(logText).not.toContain('chromium');
  });
});

describe('closeSession（空操作）', () => {
  it('不发任何网络请求，活跃计数回落', async () => {
    const provider = makeProvider();
    const session = await provider.createSession({ sessionId: 's1' });
    const providerSessionId = session.providerSessionId as string;
    expect(provider.activeCount()).toBe(1);
    await expect(provider.closeSession(providerSessionId)).resolves.toBeUndefined();
    expect(provider.activeCount()).toBe(0);
  });

  it('重复关闭也安全（幂等）', async () => {
    const provider = makeProvider();
    const session = await provider.createSession({ sessionId: 's1' });
    const providerSessionId = session.providerSessionId as string;
    await provider.closeSession(providerSessionId);
    await expect(provider.closeSession(providerSessionId)).resolves.toBeUndefined();
  });
});

describe('并发与预算', () => {
  it('并发满：canAccept 拒绝并给出原因', async () => {
    const provider = makeProvider({ maxConcurrent: 1 });
    expect(provider.canAccept()).toEqual({ ok: true });
    await provider.createSession({ sessionId: 's1' });
    const check = provider.canAccept();
    expect(check.ok).toBe(false);
    expect(check.reason).toContain('并发已满');
    expect(check.reason).toContain('(1/1)');
  });

  it('当日预算：关闭时累计运行分钟数，用完拒绝；UTC 日切后重新可用', async () => {
    let nowMs = 1_700_000_000_000;
    const provider = makeProvider({ dailyBudgetMinutes: 9, now: () => nowMs });
    const session = await provider.createSession({ sessionId: 's1' });
    nowMs += 10 * 60_000; // 跑 10 分钟 > 9 分钟预算
    await provider.closeSession(session.providerSessionId as string);

    const refused = provider.canAccept();
    expect(refused.ok).toBe(false);
    expect(refused.reason).toContain('当日预算');

    nowMs += 24 * 60 * 60 * 1000;
    expect(provider.canAccept().ok).toBe(true);
  });
});

describe('normalizeBrowserlessHost', () => {
  it('剥协议前缀与尾斜杠', () => {
    expect(normalizeBrowserlessHost('production-sfo.browserless.io')).toBe('production-sfo.browserless.io');
    expect(normalizeBrowserlessHost('https://sfo.browserless.io/')).toBe('sfo.browserless.io');
    expect(normalizeBrowserlessHost('wss://london.browserless.io')).toBe('london.browserless.io');
  });
});
