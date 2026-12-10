/**
 * 远程浏览器 provider 选择器（PR-1）单元测试。
 * 规则：按配置顺序过滤掉 canAccept 不通过的，剩下的选 activeCount 最小的，平票取配置靠前的；
 * 全部不行抛 NoRemoteCapacityError 并带每个 provider 的拒绝原因。
 */
import { describe, it, expect, vi } from 'vitest';
import { selectRemoteProvider, NoRemoteCapacityError } from '../../../../machine/remote-browser/selector.js';
import { CloudflareRemoteBrowserProvider } from '../../../../machine/remote-browser/providers/cloudflare.js';
import { StaticWsRemoteBrowserProvider } from '../../../../machine/remote-browser/providers/static-ws.js';
import type { RemoteBrowserProvider } from '../../../../machine/remote-browser/provider.js';

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

/** 构造一个并发已满的 static-ws provider */
function fullProvider(name: string, maxConcurrent: number): StaticWsRemoteBrowserProvider {
  const provider = new StaticWsRemoteBrowserProvider({ name, wsEndpoint: `ws://${name}`, maxConcurrent });
  for (let i = 0; i < maxConcurrent; i++) {
    void provider.createSession({ sessionId: `${name}-${i}` });
  }
  expect(provider.canAccept().ok).toBe(false);
  return provider;
}

/** 空闲的 static-ws provider */
function idleProvider(name: string): StaticWsRemoteBrowserProvider {
  return new StaticWsRemoteBrowserProvider({ name, wsEndpoint: `ws://${name}`, maxConcurrent: 5 });
}

/** 预算已用完的 cloudflare provider（dailyBudgetMinutes 走 createSession + closeSession 累计） */
async function budgetExhaustedProvider(name: string, budgetMinutes: number): Promise<CloudflareRemoteBrowserProvider> {
  let nowMs = 1_700_000_000_000;
  const provider = new CloudflareRemoteBrowserProvider({
    name,
    accountId: 'acct',
    apiToken: 'token',
    maxConcurrent: 5,
    dailyBudgetMinutes: budgetMinutes,
    // mock 不带 sessionId：providerSessionId 回落到机器端会话 id，正好被 closeSession 用来记账
    fetchImpl: (async () => ({
      ok: true,
      status: 200,
      json: async () => ({ webSocketDebuggerUrl: `wss://${name}` }),
    })) as unknown as typeof fetch,
    now: () => nowMs,
  });
  // 必须 await：cloudflare 的 createSession 要等 fetch 返回才登记 sessionStarts，
  // 不等的话后面 closeSession 记不到用量、预算永远不会满
  await provider.createSession({ sessionId: `${name}-s1` });
  nowMs += budgetMinutes * 60_000 + 1; // 让 closeSession 累计出超出预算的分钟数
  await provider.closeSession(`${name}-s1`);
  expect(provider.canAccept().ok).toBe(false);
  expect(provider.canAccept().reason).toContain('当日预算');
  return provider;
}

describe('selectRemoteProvider', () => {
  it('并发满的 provider 被跳过，选到空闲的那个', () => {
    const full = fullProvider('full', 1);
    const idle = idleProvider('idle');
    const chosen = selectRemoteProvider([full, idle]);
    expect(chosen.name).toBe('idle');
  });

  it('预算用完的 provider 被跳过', async () => {
    const broke = await budgetExhaustedProvider('broke', 5);
    const idle = idleProvider('idle');
    const chosen = selectRemoteProvider([broke, idle]);
    expect(chosen.name).toBe('idle');
  });

  it('activeCount 最小的优先', () => {
    const busier = idleProvider('busier');
    void busier.createSession({ sessionId: 'a' });
    void busier.createSession({ sessionId: 'b' });
    const calmer = idleProvider('calmer');
    void calmer.createSession({ sessionId: 'c' });
    const chosen = selectRemoteProvider([busier, calmer]);
    expect(chosen.name).toBe('calmer');
  });

  it('平票取配置靠前的', () => {
    const first = idleProvider('first');
    const second = idleProvider('second');
    expect(selectRemoteProvider([first, second]).name).toBe('first');
    expect(selectRemoteProvider([second, first]).name).toBe('second');
  });

  it('全部不可用：抛 NoRemoteCapacityError，带上每个 provider 的拒绝原因', async () => {
    const full = fullProvider('full', 1);
    const broke = await budgetExhaustedProvider('broke', 2);
    let error: unknown;
    try {
      selectRemoteProvider([full, broke]);
    } catch (err: unknown) {
      error = err;
    }
    expect(error).toBeInstanceOf(NoRemoteCapacityError);
    const capacityError = error as NoRemoteCapacityError;
    expect(capacityError.rejections).toEqual([
      { provider: 'full', reason: expect.stringContaining('并发已满') },
      { provider: 'broke', reason: expect.stringContaining('当日预算') },
    ]);
    expect(capacityError.message).toContain('full');
    expect(capacityError.message).toContain('broke');
  });

  it('空 provider 列表：抛 NoRemoteCapacityError', () => {
    expect(() => selectRemoteProvider([] as RemoteBrowserProvider[])).toThrow(NoRemoteCapacityError);
  });
});
