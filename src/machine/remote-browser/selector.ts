import type { RemoteBrowserProvider } from './provider.js';

/** 没有任何远程 provider 能接这个会话时的错误，带上每个 provider 的拒绝原因 */
export class NoRemoteCapacityError extends Error {
  readonly rejections: Array<{ provider: string; reason: string }>;

  constructor(rejections: Array<{ provider: string; reason: string }>) {
    const detail =
      rejections.map((item) => `${item.provider}: ${item.reason}`).join('; ') || '没有可用的远程浏览器 provider';
    super(`没有可用的远程浏览器容量（${detail}）`);
    this.name = 'NoRemoteCapacityError';
    this.rejections = rejections;
  }
}

/**
 * 按配置顺序过滤掉 canAccept 不通过的 provider，在剩下的里面选 activeCount 最小的；
 * 平票取配置靠前的。全部不行时抛 NoRemoteCapacityError。
 */
export function selectRemoteProvider(providers: RemoteBrowserProvider[]): RemoteBrowserProvider {
  const evaluated = providers.map((provider, index) => ({ provider, index, check: provider.canAccept() }));
  const candidates = evaluated.filter((item) => item.check.ok);
  if (candidates.length === 0) {
    throw new NoRemoteCapacityError(
      evaluated.map((item) => ({
        provider: item.provider.name,
        reason: item.check.reason || 'canAccept 未通过',
      }))
    );
  }
  candidates.sort((a, b) => a.provider.activeCount() - b.provider.activeCount() || a.index - b.index);
  return candidates[0].provider;
}
