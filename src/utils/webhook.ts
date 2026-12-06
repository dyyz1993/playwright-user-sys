import { z } from 'zod';
import { logger } from '@shared/utils/logger.js';
import { WebhookEventType } from '@shared/types/index.js';
import { WebhookEvent, WebhookEventModel } from '../models/webhook-event.model.js';
import { UserModel } from '../models/user.model.js';
import { isWebhookPrivateNetworkAllowed } from '../config/env.js';
import { postWebhook, WebhookTargetError } from './webhook-ssrf.js';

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

    // redirect: 'manual'：不自动跟随重定向（外网地址 302 到内网同样能打进来），307 / 308 的跟随在 postWebhook 里逐跳校验
    const result = await postWebhook(
      new URL(user.webhook_url),
      {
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
      },
      { allowPrivateNetworks: isWebhookPrivateNetworkAllowed() }
    );

    if (result.ok) {
      await WebhookEventModel.markDelivered(event.id);
      return true;
    } else {
      await WebhookEventModel.markFailed(event.id, `HTTP ${result.status}: ${result.errorText}`);
      return false;
    }
  } catch (error: unknown) {
    // 地址校验不通过（内网 / 解析失败 / 不允许的重定向）是用户配置的问题：记 warn 便于排查，错误原因写给用户
    if (error instanceof WebhookTargetError) {
      logger.warn(`Webhook 目标地址被拒绝 (userId: ${event.user_id}, event: ${event.id}): ${error.message}`);
    }
    await WebhookEventModel.markFailed(event.id, error instanceof Error ? error.message : String(error));
    return false;
  }
}

/**
 * 手动跑一轮投递，返回这一轮投递成功的事件数。
 * 真正的逻辑在 webhook-delivery.service（退避 / 年龄上限 / 放弃都在那边），这里只做转发，
 * 避免留下两套不同的重试语义。动态 import：service 那边要 import 本文件的 sendWebhookEvent，静态互相引用会成环。
 */
export async function processPendingWebhooks(limit: number = 10): Promise<number> {
  const { deliverPendingWebhooks } = await import('../services/webhook-delivery.service.js');
  const result = await deliverPendingWebhooks({ limit });
  return result.delivered;
}

export default {
  createWebhookEvent,
  sendWebhookEvent,
  processPendingWebhooks,
};
