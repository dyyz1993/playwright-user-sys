import { logger } from '@shared/utils/logger.js';
import type { CloudPlacement, SessionCreateOptions } from '@shared/types/index.js';

/**
 * 放置意图（设计 §3.1）：这次请求允许落到哪类机器。
 *
 * 判断只看请求形态和账号开关，不查库不碰调度——纯函数方便单测。
 * - 带代理 / 按站点代理分流 / 共享登录态 / 本地登录态文件 → local：这些能力只有本地机器有，
 *   派到云端网关只会到那边才失败（还会被误计入熔断）
 * - cloud === false → local（显式要求本地）
 * - cloud === true → 账号开了「允许云端」才是 remote，否则报错说明原因
 *   （cloud: true 不能越过账号开关：花费的是厂商那边的额度和钱，由管理员决定哪个账号能用）
 * - 不传 cloud → 账号开了「允许云端」是 any（主力 → 扩容 → 兜底都能落），没开是 local（行为与从前一致）
 * - Demo 会话一律 local
 */
export function resolveCloudPlacement(input: {
  options: Pick<SessionCreateOptions, 'proxy' | 'proxyBypass' | 'sharedUserData' | 'storageStatePath' | 'cloud'>;
  allowCloud: boolean;
  isDemo?: boolean;
}): CloudPlacement {
  const { options, allowCloud, isDemo } = input;

  if (isDemo) {
    return 'local';
  }

  // 只有本地机器有的能力：带这些字段的请求永远不落云端
  if (options.proxy || options.proxyBypass || options.sharedUserData || options.storageStatePath) {
    return 'local';
  }

  if (options.cloud === false) {
    return 'local';
  }

  if (options.cloud === true) {
    if (!allowCloud) {
      throw new CloudNotAllowedError();
    }
    return 'remote';
  }

  return allowCloud ? 'any' : 'local';
}

/**
 * 请求显式要求云端（cloud: true）但账号没开「允许云端」。
 * 是调用方的配置问题而不是容量问题：文案固定带「该账号未开通云端浏览器」，调用方回 403。
 */
export class CloudNotAllowedError extends Error {
  constructor() {
    super('该账号未开通云端浏览器，无法创建云端会话（cloud: true 需要管理员开启「允许使用云端浏览器」）');
    this.name = 'CloudNotAllowedError';
  }
}

/** 「没有可用机器」时给没开云端的账号补一句提示；只在确实存在云端机器时补，别误导 */
export function appendCloudHintIfUseful(message: string, hasRemoteMachine: boolean, allowCloud: boolean): string {
  if (!hasRemoteMachine || allowCloud) {
    return message;
  }
  logger.info(`本地机器无容量且存在云端网关，但账号未开通云端浏览器（allow_cloud 关）`);
  // 措辞注意：不能包含「该账号未开通云端浏览器」这个 403 触发短语（cloud: true 未开通才回 403，
  // 并发已满 + 未开通只是容量问题的提示，必须保持 503）
  return `${message}（提示：本账号未开通云端浏览器，如需使用云端兜底容量请联系管理员开启）`;
}
