import { describe, it, expect, afterEach } from 'vitest';
import fetch from 'node-fetch';
import http from 'http';
import type { RequestInit } from 'node-fetch';
import type { AddressInfo } from 'net';
import type { LookupAddress } from 'dns';
import {
  isPublicIpAddress,
  resolveWebhookTarget,
  createPinnedLookup,
  postWebhook,
  WebhookTargetError,
} from '../../../utils/webhook-ssrf.js';

/**
 * webhook 目标地址校验（src/utils/webhook-ssrf.ts）
 * 发送部分用 127.0.0.1 上的真实 HTTP 服务做端到端验证（不起浏览器）。
 */

const PUBLIC_V4 = '93.184.216.34';
const PUBLIC_V6 = '2606:4700:4700::1111';
const lookupOf = (table: Record<string, LookupAddress[] | Error>) => async (hostname: string) => {
  const result = table[hostname];
  if (!result) throw new Error(`ENOTFOUND ${hostname}`);
  if (result instanceof Error) throw result;
  return result;
};
const v4 = (address: string): LookupAddress => ({ address, family: 4 });
const v6 = (address: string): LookupAddress => ({ address, family: 6 });

describe('isPublicIpAddress —— 应拒绝的地址', () => {
  // 已知坏样本：每一段至少一个
  it.each([
    // IPv4
    ['0.0.0.0/8（本网络）', '0.0.0.0'],
    ['0.0.0.0/8', '0.1.2.3'],
    ['10.0.0.0/8', '10.0.0.1'],
    ['10.0.0.0/8 上界', '10.255.255.255'],
    ['100.64.0.0/10（CGNAT）', '100.64.0.1'],
    ['100.64.0.0/10 阿里云元数据', '100.100.100.200'],
    ['100.64.0.0/10 上界', '100.127.255.254'],
    ['127.0.0.0/8 回环', '127.0.0.1'],
    ['127.0.0.0/8', '127.8.8.8'],
    ['169.254.0.0/16 链路本地', '169.254.0.1'],
    ['169.254.0.0/16 云元数据', '169.254.169.254'],
    ['172.16.0.0/12', '172.16.0.1'],
    ['172.16.0.0/12 上界', '172.31.255.255'],
    ['192.168.0.0/16', '192.168.0.1'],
    ['192.168.0.0/16', '192.168.1.100'],
    ['224.0.0.0/4 组播', '224.0.0.1'],
    ['239.0.0.0/8 组播', '239.255.255.255'],
    ['240.0.0.0/4 保留段', '240.0.0.1'],
    ['240.0.0.0/4 广播', '255.255.255.255'],
    ['198.18.0.0/15 基准测试', '198.18.0.1'],
    ['192.0.2.0/24 文档用', '192.0.2.1'],
    // IPv6
    [':: 未指定', '::'],
    ['::1 回环', '::1'],
    ['fc00::/7 ULA', 'fc00::1'],
    ['fc00::/7 ULA', 'fd12:3456:789a::1'],
    ['fe80::/10 链路本地', 'fe80::1'],
    ['fe80::/10 上界', 'febf::1'],
    ['fec0::/10 站点本地', 'fec0::1'],
    ['ff00::/8 组播', 'ff02::1'],
    ['2001:db8::/32 文档用', '2001:db8::1'],
    // IPv4 映射 / 内嵌：按里面的 IPv4 判断
    ['::ffff:127.0.0.1', '::ffff:127.0.0.1'],
    ['::ffff:10.1.2.3', '::ffff:10.1.2.3'],
    ['::ffff:169.254.169.254', '::ffff:169.254.169.254'],
    ['::ffff:7f00:1（十六进制写法的映射地址）', '::ffff:7f00:1'],
    ['::ffff:192.168.0.1', '::ffff:192.168.0.1'],
    ['::127.0.0.1（IPv4 兼容地址）', '::127.0.0.1'],
    ['64:ff9b::10.0.0.1（NAT64）', '64:ff9b::a00:1'],
    ['2002:0a00:0001::（6to4，内嵌 10.0.0.1）', '2002:a00:1::'],
    ['2001::/32 Teredo 内嵌 10.0.0.1', '2001:0:4136:e378:8000:63bf:f5ff:fffe'],
    // 带方括号 / zone id 的字面量形态
    ['[::1]', '[::1]'],
    ['fe80::1%eth0', 'fe80::1%eth0'],
    // 不是 IP
    ['空串', ''],
    ['主机名', 'localhost'],
    ['越界的 IPv4', '999.1.1.1'],
  ])('%s：不是公网地址', (_label, address) => {
    expect(isPublicIpAddress(address), address).toBe(false);
  });
});

describe('isPublicIpAddress —— 应放行的公网地址', () => {
  it.each([
    ['1.1.1.1'],
    ['8.8.8.8'],
    ['11.0.0.1'],
    ['126.255.255.255'],
    ['128.0.0.1'],
    ['100.63.255.255'],
    ['100.128.0.1'],
    ['169.253.0.1'],
    ['169.255.0.1'],
    ['172.15.255.255'],
    ['172.32.0.1'],
    ['192.169.0.1'],
    ['198.20.0.1'],
    ['223.255.255.255'],
    ['2606:4700:4700::1111'],
    ['2001:4860:4860::8888'],
    ['240e::1'],
    ['::ffff:8.8.8.8'],
    ['::ffff:808:808'],
    ['64:ff9b::808:808'], // NAT64 内嵌 8.8.8.8
    ['2002:808:808::'], // 6to4 内嵌 8.8.8.8
  ])('%s：公网地址', (address) => {
    expect(isPublicIpAddress(address), address).toBe(true);
  });
});

describe('resolveWebhookTarget —— 解析 + 校验', () => {
  it('非 http(s) 协议：拒绝，不去解析', async () => {
    const lookup = vi.fn();
    await expect(resolveWebhookTarget(new URL('ftp://example.com/x'), lookup)).rejects.toThrow(/不是 http\(s\)/);
    expect(lookup).not.toHaveBeenCalled();
  });

  it('主机名是 IP 字面量：不经 DNS 直接判断（内网拒绝、公网放行）', async () => {
    const lookup = vi.fn();
    await expect(resolveWebhookTarget(new URL('http://127.0.0.1:3000/api/admin'), lookup)).rejects.toThrow(
      /不是公网地址.*127\.0\.0\.1/
    );
    await expect(resolveWebhookTarget(new URL('http://[::1]:8080/x'), lookup)).rejects.toThrow(/不是公网地址/);
    await expect(resolveWebhookTarget(new URL('http://169.254.169.254/latest/meta-data'), lookup)).rejects.toThrow(
      /不是公网地址/
    );
    expect(lookup).not.toHaveBeenCalled();

    await expect(resolveWebhookTarget(new URL(`http://${PUBLIC_V4}/x`), lookup)).resolves.toEqual([v4(PUBLIC_V4)]);
    expect(lookup).not.toHaveBeenCalled();
  });

  // 已知坏样本：十进制 / 十六进制 / 缩写写法的 IP，WHATWG URL 解析时会归一成点分十进制，按归一后的地址判断
  it.each([
    ['十进制回环', 'http://2130706433/x', '127.0.0.1'],
    ['十六进制回环', 'http://0x7f.0.0.1/x', '127.0.0.1'],
    ['缩写回环', 'http://127.1/x', '127.0.0.1'],
    ['整数形式的云元数据', 'http://2852039166/latest/meta-data', '169.254.169.254'],
  ])('%s（%s）：拒绝，不去解析', async (_label, raw, expected) => {
    const lookup = vi.fn();
    await expect(resolveWebhookTarget(new URL(raw), lookup)).rejects.toThrow(new RegExp(`不是公网地址.*${expected}`));
    expect(lookup).not.toHaveBeenCalled();
  });

  it('解析出多个地址，其中一个是内网：拒绝，报错里点出内网地址', async () => {
    const lookup = lookupOf({ 'hooks.example.com': [v4(PUBLIC_V4), v6(PUBLIC_V6), v4('10.0.0.5')] });
    await expect(resolveWebhookTarget(new URL('https://hooks.example.com/x'), lookup)).rejects.toThrow(
      /不是公网地址.*10\.0\.0\.5.*WEBHOOK_ALLOW_PRIVATE_NETWORKS/
    );
  });

  it('解析出的地址全是公网：返回全部地址', async () => {
    const lookup = lookupOf({ 'hooks.example.com': [v4(PUBLIC_V4), v6(PUBLIC_V6)] });
    await expect(resolveWebhookTarget(new URL('https://hooks.example.com/x'), lookup)).resolves.toEqual([
      v4(PUBLIC_V4),
      v6(PUBLIC_V6),
    ]);
  });

  it('DNS 失败：按解析失败拒绝', async () => {
    const lookup = lookupOf({});
    await expect(resolveWebhookTarget(new URL('https://nx.example.com/x'), lookup)).rejects.toThrow(WebhookTargetError);
    await expect(resolveWebhookTarget(new URL('https://nx.example.com/x'), lookup)).rejects.toThrow(/解析失败/);
  });

  it('DNS 报错（如超时）：按解析失败拒绝', async () => {
    const lookup = lookupOf({ 'slow.example.com': new Error('queryA ETIMEOUT') });
    await expect(resolveWebhookTarget(new URL('https://slow.example.com/x'), lookup)).rejects.toThrow(
      /解析失败.*ETIMEOUT/
    );
  });

  it('解析不出任何地址：拒绝', async () => {
    const lookup = lookupOf({ 'empty.example.com': [] });
    await expect(resolveWebhookTarget(new URL('https://empty.example.com/x'), lookup)).rejects.toThrow(
      /解析不出任何地址/
    );
  });
});

describe('createPinnedLookup —— 连接钉在校验过的地址上', () => {
  const addresses = [v4(PUBLIC_V4), v6(PUBLIC_V6)];

  it('{ all: true }（autoSelectFamily，Node 20+ 默认）：返回地址数组', () => {
    const callback = vi.fn();
    createPinnedLookup(addresses)('hooks.example.com', { all: true, hints: 1024 }, callback);
    expect(callback).toHaveBeenCalledWith(null, [
      { address: PUBLIC_V4, family: 4 },
      { address: PUBLIC_V6, family: 6 },
    ]);
  });

  it('不带 all：返回 address + family，不交给系统解析', () => {
    const callback = vi.fn();
    createPinnedLookup(addresses)('hooks.example.com', { family: undefined }, callback);
    expect(callback).toHaveBeenCalledWith(null, PUBLIC_V4, 4);
  });

  it('指定协议族（数字 / 字符串写法）：只在同族地址里挑', () => {
    const byNumber = vi.fn();
    createPinnedLookup(addresses)('hooks.example.com', { family: 6 }, byNumber);
    expect(byNumber).toHaveBeenCalledWith(null, PUBLIC_V6, 6);

    const byString = vi.fn();
    createPinnedLookup(addresses)('hooks.example.com', { family: 'IPv4' }, byString);
    expect(byString).toHaveBeenCalledWith(null, PUBLIC_V4, 4);
  });
});

// ---------------------------------------------------------------------------
// 端到端：真实 HTTP 服务 + 真实 node-fetch
// ---------------------------------------------------------------------------

interface RecordedRequest {
  method: string | undefined;
  url: string | undefined;
  headers: http.IncomingHttpHeaders;
  body: string;
}

interface TestServer {
  base: string;
  requests: RecordedRequest[];
  close: () => Promise<void>;
}

function readBody(request: http.IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    request.on('data', (chunk: Buffer) => chunks.push(chunk));
    request.on('end', () => resolve(Buffer.concat(chunks).toString('utf-8')));
    request.on('error', reject);
  });
}

/** 在 127.0.0.1 的随机端口起一个服务，记录收到的每个请求 */
function startServer(
  handler: (request: http.IncomingMessage, response: http.ServerResponse) => void
): Promise<TestServer> {
  const requests: RecordedRequest[] = [];
  const server = http.createServer((request, response) => {
    void (async () => {
      requests.push({
        method: request.method,
        url: request.url,
        headers: request.headers,
        body: await readBody(request),
      });
      handler(request, response);
    })().catch(() => {
      response.destroy();
    });
  });
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as AddressInfo;
      resolve({
        base: `http://127.0.0.1:${port}`,
        requests,
        close: () => new Promise((done) => server.close(() => done())),
      });
    });
  });
}

const okHandler = (_request: http.IncomingMessage, response: http.ServerResponse) => {
  response.writeHead(200, { 'Content-Type': 'application/json' });
  response.end('{"ok":true}');
};

const redirectHandler =
  (status: number, location: string) => (_request: http.IncomingMessage, response: http.ServerResponse) => {
    response.writeHead(status, { Location: location });
    response.end();
  };

const PAYLOAD = JSON.stringify({ type: 'session.connected', data: { session_id: 's-1', note: '中文 🌱' } });
const INIT = {
  method: 'POST',
  headers: { 'Content-Type': 'application/json', 'X-Webhook-Event': 'session_connected' },
  body: PAYLOAD,
  timeout: 5000,
} satisfies RequestInit;
const GUARDED = { allowPrivateNetworks: false };
const ALLOWED = { allowPrivateNetworks: true };

describe('postWebhook —— 真实回环服务', () => {
  const servers: TestServer[] = [];

  afterEach(async () => {
    for (const server of servers.splice(0)) {
      await server.close();
    }
  });

  const start = async (handler: (request: http.IncomingMessage, response: http.ServerResponse) => void) => {
    const server = await startServer(handler);
    servers.push(server);
    return server;
  };

  it('默认配置：向回环地址发送被拒绝，服务端一个请求都没收到', async () => {
    const target = await start(okHandler);
    await expect(postWebhook(new URL(`${target.base}/hook`), INIT, GUARDED)).rejects.toThrow(WebhookTargetError);
    expect(target.requests).toHaveLength(0);
  });

  it('开关打开：请求到达，是 POST 且带原来的 JSON 体和头', async () => {
    const target = await start(okHandler);
    await expect(postWebhook(new URL(`${target.base}/hook?a=1`), INIT, ALLOWED)).resolves.toEqual({
      ok: true,
      status: 200,
      errorText: '',
    });
    expect(target.requests).toHaveLength(1);
    expect(target.requests[0]).toMatchObject({
      method: 'POST',
      url: '/hook?a=1',
      body: PAYLOAD,
      headers: { 'content-type': 'application/json', 'x-webhook-event': 'session_connected' },
    });
  });

  it('开关打开：307 到另一个回环地址会被跟随，方法仍是 POST、请求体照带', async () => {
    const final = await start(okHandler);
    const first = await start(redirectHandler(307, `${final.base}/final`));
    const result = await postWebhook(new URL(`${first.base}/hook`), INIT, ALLOWED);
    expect(result).toEqual({ ok: true, status: 200, errorText: '' });
    expect(first.requests).toHaveLength(1);
    expect(final.requests).toHaveLength(1);
    expect(final.requests[0]).toMatchObject({ method: 'POST', url: '/final', body: PAYLOAD });
  });

  it('开关打开：308 同样跟随', async () => {
    const final = await start(okHandler);
    const first = await start(redirectHandler(308, `${final.base}/final`));
    await expect(postWebhook(new URL(`${first.base}/hook`), INIT, ALLOWED)).resolves.toMatchObject({ ok: true });
    expect(final.requests[0]).toMatchObject({ method: 'POST', body: PAYLOAD });
  });

  // 已知坏样本：301 / 302 / 303 语义上会变成 GET，跟随了也送不出 payload
  it.each([301, 302, 303])('开关打开：%i 不跟随，按失败处理并写清原因', async (status) => {
    const final = await start(okHandler);
    const first = await start(redirectHandler(status, `${final.base}/final`));
    const error = await postWebhook(new URL(`${first.base}/hook`), INIT, ALLOWED).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(WebhookTargetError);
    expect((error as Error).message).toContain(`重定向（HTTP ${status}）到 ${final.base}/final`);
    expect((error as Error).message).toContain('请改用最终地址');
    expect(final.requests).toHaveLength(0);
  });

  it('307 刚好 3 跳到达：成功', async () => {
    const final = await start(okHandler);
    const hop3 = await start(redirectHandler(307, `${final.base}/final`));
    const hop2 = await start(redirectHandler(307, `${hop3.base}/3`));
    const hop1 = await start(redirectHandler(307, `${hop2.base}/2`));
    await expect(postWebhook(new URL(`${hop1.base}/hook`), INIT, ALLOWED)).resolves.toMatchObject({ ok: true });
    expect(final.requests[0]).toMatchObject({ method: 'POST', body: PAYLOAD });
  });

  // 已知坏样本：要到第 5 个地址才算送达，也就是需要跟随 4 次重定向
  it('307 超过 3 跳：失败，只跟随了 3 次，最终地址收不到请求', async () => {
    const final = await start(okHandler);
    const hop4 = await start(redirectHandler(307, `${final.base}/final`));
    const hop3 = await start(redirectHandler(307, `${hop4.base}/4`));
    const hop2 = await start(redirectHandler(307, `${hop3.base}/3`));
    const hop1 = await start(redirectHandler(307, `${hop2.base}/2`));
    await expect(postWebhook(new URL(`${hop1.base}/hook`), INIT, ALLOWED)).rejects.toThrow(/重定向超过 3 跳/);
    // 第 3 次重定向（hop3 -> hop4）仍然跟随，第 4 次（hop4 -> final）不再跟
    expect([hop1, hop2, hop3, hop4].map((server) => server.requests.length)).toEqual([1, 1, 1, 1]);
    expect(final.requests).toHaveLength(0);
  });

  it('对端返回 4xx / 5xx：ok=false 并带回状态码和响应体（沿用原来的失败原因格式）', async () => {
    const target = await start((_request, response) => {
      response.writeHead(500, { 'Content-Type': 'text/plain' });
      response.end('boom');
    });
    await expect(postWebhook(new URL(`${target.base}/hook`), INIT, ALLOWED)).resolves.toEqual({
      ok: false,
      status: 500,
      errorText: 'boom',
    });
  });

  it('开关打开：307 跳到非 http(s) 地址不跟随', async () => {
    const first = await start(redirectHandler(307, 'file:///etc/passwd'));
    await expect(postWebhook(new URL(`${first.base}/hook`), INIT, ALLOWED)).rejects.toThrow(/非 http\(s\)/);
  });
});

describe('createPinnedLookup —— 真实连接', () => {
  // 直接用 http.Agent + node-fetch 连回环服务：证明 Node 25 的 net 拿自定义 lookup 返回的地址去连，不会再走系统解析
  it('主机名 hook.test 并不存在，连接仍落到钉住的地址上（autoSelectFamily 用 { all: true } 调 lookup）', async () => {
    const target = await startServer(okHandler);
    try {
      const port = new URL(target.base).port;
      const agent = new http.Agent({ lookup: createPinnedLookup([v4('127.0.0.1')]) });
      try {
        const response = await fetch(`http://hook.test:${port}/hook`, { ...INIT, agent, redirect: 'manual' });
        expect(response.status).toBe(200);
        await response.text();
      } finally {
        agent.destroy();
      }
      expect(target.requests).toHaveLength(1);
      expect(target.requests[0]).toMatchObject({ method: 'POST', body: PAYLOAD });
    } finally {
      await target.close();
    }
  });
});
