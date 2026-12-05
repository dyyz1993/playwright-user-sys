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
}));
vi.mock('../../../models/webhook-event.model.js', () => ({ WebhookEventModel: webhookModel }));

const mockFetch = vi.hoisted(() => vi.fn());
vi.mock('node-fetch', () => ({ default: (...args: unknown[]) => mockFetch(...args) }));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

import {
  createWebhookEvent,
  sendWebhookEvent,
  processPendingWebhooks,
  parseWebhookPayload,
} from '../../../utils/webhook.js';
import { WebhookEventType } from '@shared/types/index.js';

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

  it('processPendingWebhooks 跳过非 http(s) 的地址', async () => {
    webhookModel.findPending.mockResolvedValue([EVENT]);
    mockFindById.mockResolvedValue({ id: 1, webhook_url: 'file:///etc/passwd' });
    expect(await processPendingWebhooks(10)).toBe(0);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});
