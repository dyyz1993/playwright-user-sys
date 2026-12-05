import { describe, it, expect, vi, beforeEach } from 'vitest';
import { ZodError } from 'zod';

const mockFindById = vi.hoisted(() => vi.fn());
vi.mock('../../../models/user.model.js', () => ({
  UserModel: { findById: (...args: unknown[]) => mockFindById(...args) },
}));

const webhookModel = vi.hoisted(() => ({
  create: vi.fn().mockResolvedValue(undefined),
  markDelivered: vi.fn().mockResolvedValue(undefined),
  markFailed: vi.fn().mockResolvedValue(undefined),
  findPending: vi.fn().mockResolvedValue([]),
  // processPendingWebhooks 现在转发到投递器，走的是候选查询 + 放弃这两个方法
  findDeliveryCandidates: vi.fn().mockResolvedValue([]),
  findUndeliveredIdAndCreatedAt: vi.fn().mockResolvedValue([]),
  // 窗口内没有待投递的事件时，投递器按「现有最大 id 的下一条」作为起点
  maxId: vi.fn().mockResolvedValue(0),
  giveUp: vi.fn().mockResolvedValue(undefined),
  findById: vi.fn().mockResolvedValue(null),
}));
vi.mock('../../../models/webhook-event.model.js', () => ({ WebhookEventModel: webhookModel }));

const mockFetch = vi.hoisted(() => vi.fn());
vi.mock('node-fetch', () => ({ default: (...args: unknown[]) => mockFetch(...args) }));

// 发送前会解析主机名并做地址校验（webhook-ssrf.ts）：默认解析成公网地址，需要时在用例里覆盖
const mockDnsLookup = vi.hoisted(() => vi.fn());
vi.mock('dns/promises', () => ({ lookup: (...args: unknown[]) => mockDnsLookup(...args) }));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

import {
  createWebhookEvent,
  sendWebhookEvent,
  processPendingWebhooks,
  parseWebhookPayload,
} from '../../../utils/webhook.js';
import { WebhookEventType } from '@shared/types/index.js';

// DNS 默认解析成公网地址；只做 payload / 协议校验的用例不该关心它
beforeEach(() => {
  mockDnsLookup.mockResolvedValue([{ address: '93.184.216.34', family: 4 }]);
});

const EVENT = { id: 7, user_id: 1, event_type: WebhookEventType.SESSION_CONNECTED, payload: { session_id: 's-1' } };

describe('webhook —— payload 入口校验', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFindById.mockResolvedValue({ id: 1, webhook_url: 'https://hooks.example.com/x' });
  });

  it('合法的 payload：创建事件', async () => {
    await createWebhookEvent(1, WebhookEventType.SESSION_CONNECTED, { session_id: 's-1', duration: 10 });
    expect(webhookModel.create).toHaveBeenCalledWith({
      user_id: 1,
      event_type: WebhookEventType.SESSION_CONNECTED,
      payload: { session_id: 's-1', duration: 10 },
    });
  });

  // 已知坏样本：payload 不是对象（会被存成非法的 payload 列）
  it.each([
    ['null', null],
    ['undefined', undefined],
    ['数组', [1, 2]],
    ['字符串', 'session_connected'],
    ['数字', 42],
  ])('payload 不是对象（%s）：抛 ZodError，不创建事件', async (_label, payload) => {
    await expect(createWebhookEvent(1, WebhookEventType.SESSION_CONNECTED, payload as never)).rejects.toThrow(ZodError);
    expect(webhookModel.create).not.toHaveBeenCalled();
  });

  it('parseWebhookPayload 对合法对象原样返回', () => {
    expect(parseWebhookPayload({ a: 1, b: { c: new Date(0) } })).toEqual({ a: 1, b: { c: new Date(0) } });
    expect(() => parseWebhookPayload('x')).toThrow(ZodError);
  });
});

describe('webhook —— webhook_url 不是 http(s)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockFetch.mockResolvedValue({ ok: true });
  });

  it('合法的 http(s) 地址：正常发送', async () => {
    mockFindById.mockResolvedValue({ id: 1, webhook_url: 'http://hooks.example.com/x' });
    const ok = await sendWebhookEvent(EVENT as never);
    expect(ok).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(webhookModel.markDelivered).toHaveBeenCalledWith(7);
  });

  it('用户没配 webhook_url：不发送', async () => {
    mockFindById.mockResolvedValue({ id: 1, webhook_url: null });
    expect(await sendWebhookEvent(EVENT as never)).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  // 已知坏样本：用户把 webhook 指到 file:// / ftp://，服务端不该去请求
  it.each([
    ['file 协议', 'file:///etc/passwd'],
    ['ftp 协议', 'ftp://hooks.example.com/x'],
    ['gopher 协议', 'gopher://127.0.0.1:6379/_SET%20a%201'],
    ['data 协议', 'data:text/html,<script>alert(1)</script>'],
    ['没有协议', 'hooks.example.com/x'],
  ])('webhook_url 是 %s：warn + 跳过发送', async (_label, webhook_url) => {
    mockFindById.mockResolvedValue({ id: 1, webhook_url });
    const ok = await sendWebhookEvent(EVENT as never);

    expect(ok).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining('不是 http(s) 地址'));
    expect(webhookModel.markDelivered).not.toHaveBeenCalled();
    // 记一次失败，避免这条事件永远留在待发送队列里反复重试
    expect(webhookModel.markFailed).toHaveBeenCalledWith(7, expect.stringContaining('不是 http(s) 地址'));
  });

  it('webhook_url 是空串：按"没配置"处理，不发送也不 warn', async () => {
    mockFindById.mockResolvedValue({ id: 1, webhook_url: '' });
    expect(await sendWebhookEvent(EVENT as never)).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  // processPendingWebhooks 已改成投递器的薄封装：候选事件走 findDeliveryCandidates（年龄 / 退避在这里都到点）
  it('processPendingWebhooks 跳过非 http(s) 的地址', async () => {
    webhookModel.findDeliveryCandidates.mockResolvedValue([
      { ...EVENT, attempts: 0, last_attempt: null, created_at: new Date() },
    ]);
    mockFindById.mockResolvedValue({ id: 1, webhook_url: 'file:///etc/passwd' });
    expect(await processPendingWebhooks(10)).toBe(0);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('webhook —— 目标地址校验（防 SSRF）', () => {
  const PUBLIC = [{ address: '93.184.216.34', family: 4 }];
  const originalSwitch = process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS;

  /** node-fetch 的 3xx 响应：redirect: 'manual' 下由调用方自己决定跟不跟 */
  const redirectResponse = (status: number, location: string | null) => ({
    ok: false,
    status,
    headers: { get: (name: string) => (name.toLowerCase() === 'location' ? location : null) },
    text: vi.fn().mockResolvedValue(''),
    destroy: vi.fn(),
  });

  beforeEach(() => {
    vi.clearAllMocks();
    delete process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS;
    mockDnsLookup.mockResolvedValue(PUBLIC);
    mockFetch.mockResolvedValue({ ok: true, status: 200 });
  });

  afterEach(() => {
    if (originalSwitch === undefined) {
      delete process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS;
    } else {
      process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS = originalSwitch;
    }
  });

  it('合法的 http(s) 地址：正常发送（先解析，再连接到解析出的地址）', async () => {
    mockFindById.mockResolvedValue({ id: 1, webhook_url: 'http://hooks.example.com/x' });
    const ok = await sendWebhookEvent(EVENT as never);
    expect(ok).toBe(true);
    expect(mockDnsLookup).toHaveBeenCalledWith('hooks.example.com', { all: true, verbatim: true });
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(mockFetch.mock.calls[0][1]).toMatchObject({ method: 'POST', redirect: 'manual', timeout: 5000 });
    // 连接用的 Agent 只认校验过的地址
    const agent = mockFetch.mock.calls[0][1].agent;
    const callback = vi.fn();
    agent.options.lookup('hooks.example.com', { all: true }, callback);
    expect(callback).toHaveBeenCalledWith(null, PUBLIC);
    expect(webhookModel.markDelivered).toHaveBeenCalledWith(7);
  });

  it('主机名解析出内网地址：拒绝，fetch 不被调用，记一次失败', async () => {
    mockFindById.mockResolvedValue({ id: 1, webhook_url: 'http://hooks.example.com/x' });
    mockDnsLookup.mockResolvedValue([...PUBLIC, { address: '10.0.0.5', family: 4 }]);
    expect(await sendWebhookEvent(EVENT as never)).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining('Webhook 目标地址被拒绝'));
    expect(webhookModel.markDelivered).not.toHaveBeenCalled();
    expect(webhookModel.markFailed).toHaveBeenCalledWith(7, expect.stringMatching(/不是公网地址.*10\.0\.0\.5/));
  });

  it('主机名是回环 IP 字面量：不经 DNS 直接拒绝', async () => {
    mockFindById.mockResolvedValue({ id: 1, webhook_url: 'http://127.0.0.1:3000/api/admin/users' });
    expect(await sendWebhookEvent(EVENT as never)).toBe(false);
    expect(mockDnsLookup).not.toHaveBeenCalled();
    expect(mockFetch).not.toHaveBeenCalled();
    expect(webhookModel.markFailed).toHaveBeenCalledWith(7, expect.stringContaining('不是公网地址'));
  });

  it('DNS 失败：按发送失败处理', async () => {
    mockFindById.mockResolvedValue({ id: 1, webhook_url: 'http://nx.example.com/x' });
    mockDnsLookup.mockRejectedValue(new Error('getaddrinfo ENOTFOUND nx.example.com'));
    expect(await sendWebhookEvent(EVENT as never)).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
    expect(webhookModel.markFailed).toHaveBeenCalledWith(7, expect.stringContaining('解析失败'));
  });

  it('开关 WEBHOOK_ALLOW_PRIVATE_NETWORKS=true：内网地址放行，不做解析也不带自定义 Agent', async () => {
    process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS = 'true';
    mockFindById.mockResolvedValue({ id: 1, webhook_url: 'http://10.0.0.5:8080/hook' });
    expect(await sendWebhookEvent(EVENT as never)).toBe(true);
    expect(mockDnsLookup).not.toHaveBeenCalled();
    expect(mockFetch.mock.calls[0][1].agent).toBeUndefined();
    expect(mockFetch.mock.calls[0][1]).toMatchObject({ redirect: 'manual' });
    expect(webhookModel.markDelivered).toHaveBeenCalledWith(7);
  });

  it('开关取值不是字面量 true（如 1）：仍然拦截', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    process.env.WEBHOOK_ALLOW_PRIVATE_NETWORKS = '1';
    mockFindById.mockResolvedValue({ id: 1, webhook_url: 'http://10.0.0.5:8080/hook' });
    expect(await sendWebhookEvent(EVENT as never)).toBe(false);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  // 已知坏样本：公网地址 307 跳到回环 / 内网，第二跳同样要校验
  it.each([
    ['回环 IP 字面量', 'http://127.0.0.1:6379/', {}],
    ['云元数据', 'http://169.254.169.254/latest/meta-data', {}],
    [
      '解析到内网的主机名',
      'http://internal.example.com/admin',
      { 'internal.example.com': [{ address: '192.168.1.10', family: 4 }] },
    ],
  ])('公网地址 307 跳到%s：第二跳被拒绝，不发包', async (_label, location, table) => {
    mockFindById.mockResolvedValue({ id: 1, webhook_url: 'https://hooks.example.com/x' });
    mockDnsLookup.mockImplementation(async (hostname: string) => {
      const addresses = table[hostname] ?? PUBLIC;
      return addresses;
    });
    mockFetch.mockResolvedValueOnce(redirectResponse(307, location));

    expect(await sendWebhookEvent(EVENT as never)).toBe(false);
    // 只有第一跳发了包
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(webhookModel.markFailed).toHaveBeenCalledWith(7, expect.stringMatching(/不是公网地址/));
  });

  it('公网地址 307 跳到另一个公网地址：跟随，方法仍是 POST、请求体照带', async () => {
    mockFindById.mockResolvedValue({ id: 1, webhook_url: 'https://hooks.example.com/x' });
    mockFetch
      .mockResolvedValueOnce(redirectResponse(307, 'https://cdn.example.com/final'))
      .mockResolvedValueOnce({ ok: true, status: 200 });

    expect(await sendWebhookEvent(EVENT as never)).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(mockFetch.mock.calls[1][0]).toBe('https://cdn.example.com/final');
    expect(mockFetch.mock.calls[1][1]).toMatchObject({ method: 'POST', redirect: 'manual' });
    expect(mockFetch.mock.calls[1][1].body).toBe(mockFetch.mock.calls[0][1].body);
    expect(JSON.parse(mockFetch.mock.calls[1][1].body)).toMatchObject({
      type: WebhookEventType.SESSION_CONNECTED,
      data: { session_id: 's-1' },
    });
    expect(webhookModel.markDelivered).toHaveBeenCalledWith(7);
  });

  it.each([301, 302, 303])('公网地址 %i 重定向：不跟随，失败原因里写清最终地址', async (status) => {
    mockFindById.mockResolvedValue({ id: 1, webhook_url: 'https://hooks.example.com/x' });
    mockFetch.mockResolvedValueOnce(redirectResponse(status, 'https://www.example.com/new-url'));

    expect(await sendWebhookEvent(EVENT as never)).toBe(false);
    expect(mockFetch).toHaveBeenCalledTimes(1);
    expect(webhookModel.markFailed).toHaveBeenCalledWith(
      7,
      expect.stringContaining(
        `重定向（HTTP ${status}）到 https://www.example.com/new-url，不会自动跟随，请改用最终地址`
      )
    );
  });

  it('307 超过 3 跳：失败', async () => {
    mockFindById.mockResolvedValue({ id: 1, webhook_url: 'https://hooks.example.com/x' });
    mockFetch.mockResolvedValue(redirectResponse(307, 'https://hooks.example.com/next'));

    expect(await sendWebhookEvent(EVENT as never)).toBe(false);
    // 首个地址 + 跟随 3 次 = 4 次请求，第 4 次重定向不再跟
    expect(mockFetch).toHaveBeenCalledTimes(4);
    expect(webhookModel.markFailed).toHaveBeenCalledWith(7, expect.stringContaining('重定向超过 3 跳'));
  });

  it('processPendingWebhooks：地址被拒绝的事件不占成功数', async () => {
    webhookModel.findDeliveryCandidates.mockResolvedValue([
      { ...EVENT, attempts: 0, last_attempt: null, created_at: new Date() },
    ]);
    mockFindById.mockResolvedValue({ id: 1, webhook_url: 'http://10.0.0.5:8080/hook' });
    expect(await processPendingWebhooks(10)).toBe(0);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('processPendingWebhooks：只返回投递成功数，失败和放弃都不算', async () => {
    // 投递器分「新事件 / 重试」两条流查候选，这里按查询参数区分，重试流给空
    const candidates = [
      { ...EVENT, id: 1, user_id: 1, attempts: 0, last_attempt: null, created_at: new Date() },
      { ...EVENT, id: 2, user_id: 2, attempts: 0, last_attempt: null, created_at: new Date() },
      { ...EVENT, id: 3, user_id: 3, attempts: 0, last_attempt: null, created_at: new Date() },
    ];
    webhookModel.findDeliveryCandidates.mockImplementation(async (query: { attempts?: number }) =>
      query.attempts === 0 ? candidates : []
    );
    // 事件 1：用户查不到 → 投递器直接放弃，不发包；事件 2：HTTP 500；事件 3：成功
    mockFindById.mockImplementation(async (userId: number) => {
      if (userId === 1) return null;
      return { id: userId, webhook_url: 'https://hooks.example.com/x' };
    });
    mockFetch
      .mockResolvedValueOnce({ ok: false, status: 500, text: async () => 'server error' })
      .mockResolvedValueOnce({ ok: true, status: 200, text: async () => '' });

    expect(await processPendingWebhooks(10)).toBe(1);
    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(webhookModel.giveUp).toHaveBeenCalledWith(
      1,
      expect.any(Number),
      expect.stringContaining('未配置 webhook_url')
    );
    expect(webhookModel.markFailed).toHaveBeenCalledWith(2, expect.stringContaining('HTTP 500'));
    expect(webhookModel.markDelivered).toHaveBeenCalledWith(3);
  });
});
