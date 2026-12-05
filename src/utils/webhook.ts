import fetch from 'node-fetch';
import { z } from 'zod';
import { logger } from '@shared/utils/logger.js';
import { WebhookEventType } from '@shared/types/index.js';
import { WebhookEvent, WebhookEventModel } from '../models/webhook-event.model.js';
import { UserModel } from '../models/user.model.js';

// webhook 的 payload 会被 JSON.stringify 后存库再 POST 出去，必须是一个普通的键值对象
const webhookPayloadSchema = z.record(z.string(), z.unknown());

/** 校验 webhook payload：可 JSON 序列化的对象；不合法抛 ZodError（调用方传错了，属于程序错误） */
export function parseWebhookPayload(payload: unknown): Record<string, unknown> {
  return webhookPayloadSchema.parse(payload);
}

/** webhook_url 只放行 http(s) 地址 */
const webhookUrlSchema = z
  .string()
  .url()
  .refine((value) => /^https?:\/\//i.test(value), 'webhook_url 必须是 http(s) 地址');

// 创建 Webhook 事件
export async function createWebhookEvent(
  userId: number,
  eventType: WebhookEventType,
  payload: Record<string, unknown>
): Promise<void> {
  const safePayload = parseWebhookPayload(payload);
  const user = await UserModel.findById(userId);

  // 只有当用户配置了 webhook URL 时才创建事件
  if (user && user.webhook_url) {
    await WebhookEventModel.create({
      user_id: userId,
      event_type: eventType,
      payload: safePayload,
    });
  }
}

// 发送 Webhook 事件
export async function sendWebhookEvent(event: WebhookEvent): Promise<boolean> {
  try {
    const user = await UserModel.findById(event.user_id);
    if (!user || !user.webhook_url) {
      return false;
    }

    // webhook_url 是用户自己填的：不是 http(s) 就不发包（file:// / ftp:// 这类协议不该由服务端去请求）
    if (!webhookUrlSchema.safeParse(user.webhook_url).success) {
      logger.warn(
        `Webhook URL 不是 http(s) 地址，跳过发送 (userId: ${user.id}, event: ${event.id}): ${user.webhook_url}`
      );
      await WebhookEventModel.markFailed(event.id, 'webhook_url 不是 http(s) 地址，已跳过发送');
      return false;
    }

    const response = await fetch(user.webhook_url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'X-Webhook-Event': event.event_type,
      },
      body: JSON.stringify({
        type: event.event_type,
        timestamp: new Date().toISOString(),
        data: event.payload,
      }),
      timeout: 5000, // 5 秒超时
    });

    if (response.ok) {
      await WebhookEventModel.markDelivered(event.id);
      return true;
    } else {
      const errorText = await response.text();
      await WebhookEventModel.markFailed(event.id, `HTTP ${response.status}: ${errorText}`);
      return false;
    }
  } catch (error: unknown) {
    await WebhookEventModel.markFailed(event.id, error instanceof Error ? error.message : String(error));
    return false;
  }
}

// 处理待发送的 Webhook 事件
export async function processPendingWebhooks(limit: number = 10): Promise<number> {
  const pendingEvents = await WebhookEventModel.findPending(limit);
  let successCount = 0;

  for (const event of pendingEvents) {
    const success = await sendWebhookEvent(event);
    if (success) {
      successCount++;
    }
  }

  return successCount;
}

export default {
  createWebhookEvent,
  sendWebhookEvent,
  processPendingWebhooks,
};
