import { describe, it, expect, afterEach, vi } from 'vitest';
import { isWebhookPrivateNetworkAllowed } from '../../../config/env.js';

/**
 * WEBHOOK_ALLOW_PRIVATE_NETWORKS（src/config/env.ts）
 * 调用时读取：测试会在 import 之后再设置它，不能在 import 时定死。
 */

const original = process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS;

function restoreEnv(value: string | undefined): void {
  if (value === undefined) {
    delete process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS;
  } else {
    process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS = value;
  }
}

describe('WEBHOOK_ALLOW_PRIVATE_NETWORKS', () => {
  afterEach(() => {
    restoreEnv(original);
    vi.restoreAllMocks();
  });

  it('未设置：不允许内网（默认拦截）', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    restoreEnv(undefined);
    expect(isWebhookPrivateNetworkAllowed()).toBe(false);
  });

  it('只有字面量 true 才允许（大小写、1、yes、空串都不认，与 HTTPS 的历史行为一致）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);

    process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS = 'true';
    expect(isWebhookPrivateNetworkAllowed()).toBe(true);

    // 已知坏样本：其它写法一律视为不允许
    for (const value of ['false', 'True', 'TRUE', '1', 'yes', '', 'on']) {
      process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS = value;
      expect(isWebhookPrivateNetworkAllowed(), JSON.stringify(value)).toBe(false);
    }
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('WEBHOOK_ALLOW_PRIVATE_NETWORKS'));
  });

  it('在调用时读取：同一个进程里切换开关立即生效，不需要重新 import', () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    restoreEnv(undefined);
    expect(isWebhookPrivateNetworkAllowed()).toBe(false);
    process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS = 'true';
    expect(isWebhookPrivateNetworkAllowed()).toBe(true);
    process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS = 'false';
    expect(isWebhookPrivateNetworkAllowed()).toBe(false);
  });
});
