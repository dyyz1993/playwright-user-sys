import { lookup as dnsLookup } from 'dns/promises';
import http from 'http';
import { Readable } from 'stream';
import https from 'https';
import { isIP } from 'net';
import type { LookupAddress } from 'dns';
import type { LookupFunction } from 'net';
import fetch, { RequestInit, Response } from 'node-fetch';

/**
 * webhook 目标地址校验（防 SSRF）。
 *
 * webhook_url 是用户自己填的，服务端会替用户去请求：不拦的话可以填 `http://127.0.0.1:3000/api/admin/...`、
 * 云元数据 `http://169.254.169.254/...` 或任意内网地址，把服务端当成进入内网的跳板。
 * 这里在发包前解析主机名，只要有一个地址不是公网地址就拒绝；连接时再用校验过的地址，
 * 不让 fetch 二次解析（防 DNS 重绑定：校验时解析成公网、真正连接时再解析成内网）。
 */

/** 目标地址校验不通过 / 解析失败 / 重定向不允许跟随。message 会进 webhook_events.error，要让用户看得懂并知道怎么改 */
export class WebhookTargetError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'WebhookTargetError';
  }
}

/** 允许内网的部署在报错里提示这个开关，用户才知道该找谁 */
const PRIVATE_NETWORK_HINT = '如需访问内网地址，请由服务端管理员设置 WEBHOOK_ALLOW_PRIVATE_NETWORKS=true';

/** 307 / 308 会保留方法和请求体，所以允许跟随；301 / 302 / 303 语义上会变成 GET，跟随了也送不出 payload */
const FOLLOWED_REDIRECT_STATUSES: ReadonlySet<number> = new Set([307, 308]);
const NOT_FOLLOWED_REDIRECT_STATUSES: ReadonlySet<number> = new Set([301, 302, 303]);
const MAX_REDIRECTS = 3;

// ---------------------------------------------------------------------------
// 地址分类
// ---------------------------------------------------------------------------

/** 把 IPv4 的四段折成一个 32 位无符号数 */
function ipv4ToNumber(octets: readonly number[]): number {
  return ((octets[0] << 24) | (octets[1] << 16) | (octets[2] << 8) | octets[3]) >>> 0;
}

/** 非公网 IPv4 段：[网段, 前缀长度] */
const NON_PUBLIC_IPV4_RANGES: ReadonlyArray<readonly [string, number]> = [
  ['0.0.0.0', 8], // "本网络"
  ['10.0.0.0', 8],
  ['100.64.0.0', 10], // CGNAT；阿里云元数据 100.100.100.200 也在这一段
  ['127.0.0.0', 8],
  ['169.254.0.0', 16], // 链路本地；云元数据 169.254.169.254 在这一段
  ['172.16.0.0', 12],
  ['192.0.0.0', 24], // IETF 协议保留
  ['192.0.2.0', 24], // TEST-NET-1
  ['192.88.99.0', 24], // 6to4 中继（已废弃）
  ['192.168.0.0', 16],
  ['198.18.0.0', 15], // 基准测试
  ['198.51.100.0', 24], // TEST-NET-2
  ['203.0.113.0', 24], // TEST-NET-3
  ['224.0.0.0', 4], // 组播
  ['240.0.0.0', 4], // 保留段，含 255.255.255.255
];

function isPublicIpv4(octets: readonly number[]): boolean {
  const value = ipv4ToNumber(octets);
  return !NON_PUBLIC_IPV4_RANGES.some(([base, bits]) => {
    const mask = (0xffffffff << (32 - bits)) >>> 0;
    return (value & mask) >>> 0 === (ipv4ToNumber(base.split('.').map(Number)) & mask) >>> 0;
  });
}

/** 把 IPv6 展开成 8 组 16 位数；末尾的内嵌 IPv4（如 ::ffff:1.2.3.4）折成两组。格式不对返回 null */
function expandIpv6(address: string): number[] | null {
  const halves = address.split('::');
  if (halves.length > 2) return null;

  const toGroups = (part: string): number[] | null => {
    if (part === '') return [];
    const pieces = part.split(':');
    const last = pieces[pieces.length - 1];
    if (last.includes('.')) {
      if (isIP(last) !== 4) return null;
      const octets = last.split('.').map(Number);
      pieces.splice(-1, 1, ((octets[0] << 8) | octets[1]).toString(16), ((octets[2] << 8) | octets[3]).toString(16));
    }
    const groups: number[] = [];
    for (const piece of pieces) {
      if (!/^[0-9a-fA-F]{1,4}$/.test(piece)) return null;
      groups.push(parseInt(piece, 16));
    }
    return groups;
  };

  const head = toGroups(halves[0]);
  if (!head) return null;
  if (halves.length === 1) return head.length === 8 ? head : null;

  const tail = toGroups(halves[1]);
  if (!tail) return null;
  const missing = 8 - head.length - tail.length;
  // `::` 至少代表一组 0
  if (missing < 1) return null;
  return [...head, ...new Array<number>(missing).fill(0), ...tail];
}

function ipv6InCidr(groups: readonly number[], base: string, bits: number): boolean {
  const baseGroups = expandIpv6(base);
  if (!baseGroups) return false;
  for (let i = 0; i < 8; i += 1) {
    const remaining = bits - i * 16;
    if (remaining <= 0) break;
    const mask = remaining >= 16 ? 0xffff : (0xffff << (16 - remaining)) & 0xffff;
    if ((groups[i] & mask) !== (baseGroups[i] & mask)) return false;
  }
  return true;
}

/** 末 32 位里内嵌的 IPv4 */
function embeddedIpv4(lowGroup: number, highGroup: number): number[] {
  return [lowGroup >> 8, lowGroup & 0xff, highGroup >> 8, highGroup & 0xff];
}

const allZero = (groups: readonly number[], count: number): boolean =>
  groups.slice(0, count).every((group) => group === 0);

/**
 * IPv6 里能内嵌 IPv4 的过渡地址，按内嵌的 IPv4 判断：
 * - `::a.b.c.d` / `::ffff:a.b.c.d`（前 80 位全 0）：IPv4 兼容 / 映射地址，Node 在双栈上就可能解析出这种形态
 * - `64:ff9b::/96`：NAT64
 * - `2002::/16`：6to4，IPv4 在第 2、3 组
 * - `2001::/32`：Teredo，IPv4 在末两组且按位取反
 */
function ipv4EmbeddedInIpv6(groups: readonly number[]): number[] | null {
  if (allZero(groups, 5)) return embeddedIpv4(groups[6], groups[7]);
  if (ipv6InCidr(groups, '64:ff9b::', 96)) return embeddedIpv4(groups[6], groups[7]);
  if (groups[0] === 0x2002) return embeddedIpv4(groups[1], groups[2]);
  if (ipv6InCidr(groups, '2001::', 32)) return embeddedIpv4(groups[6] ^ 0xffff, groups[7] ^ 0xffff);
  return null;
}

/** 非公网 IPv6 段：[网段, 前缀长度]。能内嵌 IPv4 的几段在 ipv4EmbeddedInIpv6 里单独处理 */
const NON_PUBLIC_IPV6_RANGES: ReadonlyArray<readonly [string, number]> = [
  ['100::', 64], // 丢弃前缀
  ['2001:2::', 48], // 基准测试
  ['2001:db8::', 32], // 文档用
  ['3fff::', 20], // 文档用
  ['fc00::', 7], // ULA
  ['fe80::', 10], // 链路本地
  ['fec0::', 10], // 站点本地（已废弃）
  ['ff00::', 8], // 组播
];

function isPublicIpv6(groups: readonly number[]): boolean {
  const embedded = ipv4EmbeddedInIpv6(groups);
  // :: / ::1 的前 80 位也是 0，内嵌的 0.0.0.0 / 0.0.0.1 同样不是公网地址，一并覆盖
  if (embedded) return isPublicIpv4(embedded);
  return !NON_PUBLIC_IPV6_RANGES.some(([base, bits]) => ipv6InCidr(groups, base, bits));
}

/**
 * 判断一个 IP 是否公网地址。内网 / 回环 / 链路本地 / CGNAT / 云元数据 / 组播 / 保留段都不算公网。
 * 不是合法 IP 的字符串一律按非公网处理（调用方不该放行一个看不懂的地址）。
 */
export function isPublicIpAddress(address: string): boolean {
  // 去掉 IPv6 字面量的方括号和 zone id（fe80::1%eth0）
  const bare = address.replace(/^\[|\]$/g, '').split('%')[0];
  if (isIP(bare) === 4) return isPublicIpv4(bare.split('.').map(Number));
  const groups = isIP(bare) === 6 ? expandIpv6(bare) : null;
  return groups !== null && isPublicIpv6(groups);
}

// ---------------------------------------------------------------------------
// 解析 + 校验
// ---------------------------------------------------------------------------

/** 解析主机名得到全部地址；测试会替换它 */
export type HostnameLookup = (hostname: string) => Promise<LookupAddress[]>;

const lookupAll: HostnameLookup = async (hostname) => {
  // verbatim: 按 DNS 返回的顺序，不做 IPv4 优先重排，这里要的是"全部地址"
  const result = await dnsLookup(hostname, { all: true, verbatim: true });
  return result.map((item) => ({ address: item.address, family: item.family }));
};

/**
 * 解析 webhook 目标并校验：协议必须是 http(s)，主机名解析出的每一个地址都必须是公网地址。
 * 返回校验通过的地址，连接时用（见 createPinnedLookup）。
 */
export async function resolveWebhookTarget(url: URL, lookup: HostnameLookup = lookupAll): Promise<LookupAddress[]> {
  if (!/^https?:$/.test(url.protocol)) {
    throw new WebhookTargetError('webhook 地址不是 http(s) 地址，已跳过发送');
  }

  // URL 的 IPv6 主机名带方括号；DNS 查询和 isIP 都要不带括号的形态
  const hostname = url.hostname.replace(/^\[|\]$/g, '');
  if (hostname === '') {
    throw new WebhookTargetError(`webhook 地址缺少主机名，已拒绝发送: ${url.href}`);
  }

  let addresses: LookupAddress[];
  const literalFamily = isIP(hostname);
  if (literalFamily !== 0) {
    // 主机名就是 IP 字面量：不经 DNS，直接判断
    addresses = [{ address: hostname, family: literalFamily }];
  } else {
    try {
      addresses = await lookup(hostname);
    } catch (error: unknown) {
      throw new WebhookTargetError(
        `webhook 地址解析失败，已拒绝发送: ${url.href} (${error instanceof Error ? error.message : String(error)})`
      );
    }
    if (addresses.length === 0) {
      throw new WebhookTargetError(`webhook 地址解析不出任何地址，已拒绝发送: ${url.href}`);
    }
  }

  const blocked = addresses.filter((item) => !isPublicIpAddress(item.address));
  if (blocked.length > 0) {
    throw new WebhookTargetError(
      `webhook 目标地址不是公网地址（内网 / 回环 / 链路本地 / 云元数据），已拒绝发送: ${url.href} -> ${blocked
        .map((item) => item.address)
        .join(', ')}；${PRIVATE_NETWORK_HINT}`
    );
  }

  return addresses;
}

/**
 * 把连接钉在校验过的地址上。Node 的 net 在 autoSelectFamily（Node 20+ 默认开）下会用 `{ all: true }` 调 lookup
 * 并期望拿到数组，关掉时拿到的是 `string + family`，两种形态都要给对。
 */
export function createPinnedLookup(addresses: readonly LookupAddress[]): LookupFunction {
  const pinned = addresses.map((item) => ({ address: item.address, family: item.family }));
  return (_hostname, options, callback) => {
    if (options.all) {
      callback(null, pinned);
      return;
    }
    // net 指定了协议族时只在同族的地址里挑（LookupOptions 的 family 可能是数字也可能是字符串）
    const wanted =
      options.family === 4 || options.family === 'IPv4'
        ? 4
        : options.family === 6 || options.family === 'IPv6'
          ? 6
          : undefined;
    const match = wanted === undefined ? pinned[0] : (pinned.find((item) => item.family === wanted) ?? pinned[0]);
    callback(null, match.address, match.family);
  };
}

/** 每个请求一个 Agent：lookup 只认这一次校验出的地址，用完就销毁，不会把钉死的解析结果留给别的请求复用 */
function createPinnedAgent(url: URL, addresses: readonly LookupAddress[]): http.Agent {
  const options = { lookup: createPinnedLookup(addresses), keepAlive: false };
  return url.protocol === 'https:' ? new https.Agent(options) : new http.Agent(options);
}

// ---------------------------------------------------------------------------
// 发送（含重定向处理）
// ---------------------------------------------------------------------------

export interface WebhookPostOptions {
  /** WEBHOOK_ALLOW_PRIVATE_NETWORKS=true：跳过地址校验，直接交给 fetch（内网 webhook 消费者的部署用） */
  allowPrivateNetworks: boolean;
  /** 测试替换 DNS 用 */
  lookup?: HostnameLookup;
}

export interface WebhookPostResult {
  ok: boolean;
  status: number;
  /** 失败时的响应体（沿用原来的 `HTTP <status>: <body>` 失败原因） */
  errorText: string;
}

async function requestOnce(
  url: URL,
  init: RequestInit,
  options: WebhookPostOptions
): Promise<{ response: Response; agent: http.Agent | undefined }> {
  if (options.allowPrivateNetworks) {
    // 不校验的部署不做解析，让 fetch 自己来（与加校验之前的行为一致）
    const response = await fetch(url.href, { ...init, redirect: 'manual' });
    return { response, agent: undefined };
  }

  const addresses = await resolveWebhookTarget(url, options.lookup);
  const agent = createPinnedAgent(url, addresses);
  try {
    const response = await fetch(url.href, { ...init, agent, redirect: 'manual' });
    return { response, agent };
  } catch (error: unknown) {
    agent.destroy();
    throw error;
  }
}

/**
 * POST 到 webhook 地址，不自动跟随 301 / 302 / 303，307 / 308 最多跟随 3 跳且每一跳都重新做地址校验。
 * 成功与否只看状态码，成功时不读响应体（与改动前一致）。
 */
export async function postWebhook(
  url: URL,
  init: RequestInit,
  options: WebhookPostOptions
): Promise<WebhookPostResult> {
  let current = url;

  for (let redirects = 0; ; redirects += 1) {
    const { response, agent } = await requestOnce(current, init, options);
    try {
      if (!FOLLOWED_REDIRECT_STATUSES.has(response.status) && !NOT_FOLLOWED_REDIRECT_STATUSES.has(response.status)) {
        if (response.ok) {
          return { ok: true, status: response.status, errorText: '' };
        }
        const errorText = await response.text();
        return { ok: false, status: response.status, errorText };
      }

      const location = response.headers.get('location');
      if (NOT_FOLLOWED_REDIRECT_STATUSES.has(response.status)) {
        throw new WebhookTargetError(
          `webhook 地址重定向（HTTP ${response.status}）到 ${location ?? '（没有 Location）'}，不会自动跟随，请改用最终地址`
        );
      }
      if (!location) {
        throw new WebhookTargetError(`webhook 地址返回 HTTP ${response.status} 但没有 Location，发送失败`);
      }
      let next: URL;
      try {
        next = new URL(location, current);
      } catch {
        // Location 不是合法 URL：new URL 只会因为格式不对抛错，原因带上原始值
        throw new WebhookTargetError(
          `webhook 地址返回 HTTP ${response.status} 但 Location 不是合法地址（${location}），发送失败`
        );
      }
      if (!/^https?:$/.test(next.protocol)) {
        throw new WebhookTargetError(`webhook 地址重定向到非 http(s) 地址 ${next.href}，不会跟随`);
      }
      if (redirects >= MAX_REDIRECTS) {
        throw new WebhookTargetError(`webhook 地址重定向超过 ${MAX_REDIRECTS} 跳，发送失败`);
      }
      // 方法仍是 POST、请求体照带，所以只换地址，其它 init 原样复用
      current = next;
    } finally {
      // 成功不读响应体、重定向的响应体也不需要：主动释放连接，否则这个一次性 Agent 的 socket 要等对端关闭才回收。
      // node-fetch v2 的类型声明里没有 Response.destroy()，运行时它的 body 就是 node 的 Readable，直接销毁流
      if (response.body instanceof Readable) {
        response.body.destroy();
      }
      agent?.destroy();
    }
  }
}

export default {
  isPublicIpAddress,
  resolveWebhookTarget,
  createPinnedLookup,
  postWebhook,
  WebhookTargetError,
};
