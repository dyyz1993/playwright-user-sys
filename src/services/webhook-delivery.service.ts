import { env } from '../config/env.js';
import { logger } from '@shared/utils/logger.js';
import { UserModel } from '../models/user.model.js';
import { WebhookEvent, WebhookEventModel } from '../models/webhook-event.model.js';
import { sendWebhookEvent } from '../utils/webhook.js';
import { toEpochMs } from '../utils/time.js';

/**
 * Webhook 投递器（#89）
 *
 * 以前事件只会写进 webhook_events（delivered=0, attempts=0），没有任何入口把它发出去；
 * 这里按固定间隔取候选事件、顺序逐条投递，失败按退避重试，超过最大次数放弃。
 *
 * 时间比较一律在 JS 里做（toEpochMs 归一成毫秒）：同一个 datetime 列取出来可能是毫秒数也可能是文本，
 * 不能在 SQL 里比；SQL 只按自增 id 限定范围和排序。
 */

/** 第 n 次失败后到下一次尝试的等待时间（下标 = 已失败次数 - 1；超出取最后一档） */
export const WEBHOOK_RETRY_BACKOFF_MS = [30_000, 120_000, 600_000, 3_600_000] as const; // 30s / 2min / 10min / 1h

/** 一轮里最多处理（投递 + 放弃）多少条 */
const DEFAULT_BATCH_LIMIT = 20;
/** 每条流一轮最多翻多少页：前面堆着大量到不了点 / 超龄的行时，不让单轮扫全表 */
const MAX_SCAN_PAGES = 5;
/** 启动时按年龄找 minEventId，每页取多少行 */
const MIN_EVENT_ID_PAGE_SIZE = 500;

export interface DeliverOptions {
  /** 单个事件最多尝试次数；缺省读 WEBHOOK_MAX_DELIVERY_ATTEMPTS */
  maxAttempts?: number;
  /** 只投递创建不超过这个时长的事件（毫秒），0 表示不限；缺省读 WEBHOOK_MAX_EVENT_AGE_MS */
  maxEventAgeMs?: number;
  /** 只看该 id 起的事件（投递器启动时按年龄上限算出来）；不传则本轮现算 */
  minEventId?: number;
  /** 一轮最多处理多少条，默认 20 */
  limit?: number;
  now?: () => number;
}

export interface DeliveryResult {
  /** 这一轮投递成功的事件数 */
  delivered: number;
  /** 这一轮投递失败（已记一次尝试，等退避）的事件数 */
  failed: number;
  /** 这一轮直接放弃（用户不存在 / 未配置 webhook_url）的事件数 */
  givenUp: number;
  /** 处理过程中抛错的事件数（这一轮跳过，下一轮还会被选中） */
  errors: number;
  /** true = 上一轮还没跑完，这一轮被跳过 */
  skipped: boolean;
}

interface ResolvedOptions {
  maxAttempts: number;
  maxEventAgeMs: number;
  /** null = 还没算过（按年龄上限 > 0 在本轮现算） */
  minEventId: number | null;
  limit: number;
  now: () => number;
}

/** 一条流（新事件 / 重试）里的候选事件 */
interface CandidateStream {
  attempts?: number;
  minAttempts?: number;
  /** 这条流里「可以现在处理」的判断（年龄之外的条件） */
  isDue: (event: WebhookEvent, now: number) => boolean;
}

// 上一轮是否还在跑：定时器回调不等上一轮结束，这里挡住并发重入
let running = false;

function resolveOptions(options: DeliverOptions): ResolvedOptions {
  const positiveInt = (value: number | undefined, fallback: number): number => {
    // 调用方传了非法值（0 / 负数 / 小数）时退回默认，而不是让查询条件变成 attempts < 0
    if (value === undefined || !Number.isFinite(value) || value < 1) {
      return fallback;
    }
    return Math.floor(value);
  };
  const nonNegativeInt = (value: number | undefined, fallback: number): number => {
    if (value === undefined || !Number.isFinite(value) || value < 0) {
      return fallback;
    }
    return Math.floor(value);
  };

  return {
    maxAttempts: positiveInt(options.maxAttempts, env.WEBHOOK_MAX_DELIVERY_ATTEMPTS),
    maxEventAgeMs: nonNegativeInt(options.maxEventAgeMs, env.WEBHOOK_MAX_EVENT_AGE_MS),
    minEventId: options.minEventId ?? null,
    limit: positiveInt(options.limit, DEFAULT_BATCH_LIMIT),
    now: options.now ?? Date.now,
  };
}

/** 事件创建时间是否在年龄窗口内；上限为 0 不限年龄 */
function isWithinMaxAge(event: WebhookEvent, options: ResolvedOptions, now: number): boolean {
  if (options.maxEventAgeMs === 0) {
    return true;
  }
  const createdMs = toEpochMs(event.created_at);
  // 创建时间读不出来（列被写坏了）的按超龄处理：宁可漏发一条脏数据，也不把它发出去
  if (createdMs === null) {
    return false;
  }
  return now - createdMs <= options.maxEventAgeMs;
}

/** 是否到了重试时间：从没试过立即投；否则距上次尝试要满对应的退避档 */
export function isWebhookRetryDue(event: Pick<WebhookEvent, 'attempts' | 'last_attempt'>, now: number): boolean {
  if (event.attempts === 0) {
    return true;
  }
  const lastAttemptMs = toEpochMs(event.last_attempt);
  // 有尝试次数却没有 last_attempt（历史脏数据）：不卡它，按到点处理
  if (lastAttemptMs === null) {
    return true;
  }
  const index = Math.min(event.attempts, WEBHOOK_RETRY_BACKOFF_MS.length) - 1;
  return now - lastAttemptMs >= WEBHOOK_RETRY_BACKOFF_MS[index];
}

/**
 * 按年龄上限算 minEventId：未投递事件里第一条「创建时间 ≥ now − 上限」的 id；
 * 上限为 0 → 0；窗口内没有待投递的事件 → 现有最大 id 的下一条（表为空就是 1）。
 * 只把 id, created_at 两列取到 JS 里比，每轮查询据此限定范围。
 */
export async function resolveMinEventId(now: number, maxEventAgeMs: number): Promise<number> {
  if (maxEventAgeMs === 0) {
    return 0;
  }
  const cutoffMs = now - maxEventAgeMs;
  let afterId = 0;
  for (;;) {
    const rows = await WebhookEventModel.findUndeliveredIdAndCreatedAt(afterId, MIN_EVENT_ID_PAGE_SIZE);
    for (const row of rows) {
      const createdMs = toEpochMs(row.created_at);
      if (createdMs !== null && createdMs >= cutoffMs) {
        return row.id;
      }
    }
    if (rows.length < MIN_EVENT_ID_PAGE_SIZE) {
      break;
    }
    afterId = rows[rows.length - 1].id;
  }
  // 这个值会被定时器一直记着。重启后积压为空是最常见的情况，此时不能返回一个永远达不到的数：
  // 那样启动之后新建的事件（id 都比它小）也永远选不中。从「现有最大 id 的下一条」开始看，
  // 新事件都选得中，更早的历史积压（不该补发）都选不中
  return (await WebhookEventModel.maxId()) + 1;
}

/** 取一条流里到点的事件（按 id 升序），最多收集 limit 条；翻页次数有上限 */
async function collectDueEvents(
  stream: CandidateStream,
  options: ResolvedOptions,
  minEventId: number
): Promise<WebhookEvent[]> {
  const due: WebhookEvent[] = [];
  let afterId: number | undefined;
  for (let page = 0; page < MAX_SCAN_PAGES && due.length < options.limit; page++) {
    const candidates = await WebhookEventModel.findDeliveryCandidates({
      maxAttempts: options.maxAttempts,
      minEventId,
      limit: options.limit,
      afterId,
      attempts: stream.attempts,
      minAttempts: stream.minAttempts,
    });
    for (const event of candidates) {
      if (
        due.length < options.limit &&
        isWithinMaxAge(event, options, options.now()) &&
        stream.isDue(event, options.now())
      ) {
        due.push(event);
      }
    }
    if (candidates.length < options.limit) {
      break;
    }
    afterId = candidates[candidates.length - 1].id;
  }
  return due;
}

/** 处理单条事件；抛错由调用方接住，不能让同轮其它事件跟着中断 */
async function processEvent(event: WebhookEvent, options: ResolvedOptions, result: DeliveryResult): Promise<void> {
  // 先查用户：用户不存在 / 没配 webhook_url 的事件重试也不会成功，直接放弃，不发请求
  const user = await UserModel.findById(event.user_id);
  if (!user || !user.webhook_url) {
    await WebhookEventModel.giveUp(event.id, options.maxAttempts, '用户未配置 webhook_url，已放弃投递');
    result.givenUp++;
    logger.warn(`Webhook 事件放弃：用户不存在或未配置 webhook_url (eventId: ${event.id}, userId: ${event.user_id})`);
    return;
  }

  // 发送 + 落库（markDelivered / markFailed）沿用 sendWebhookEvent，这里不改它的行为
  const success = await sendWebhookEvent(event);
  if (success) {
    result.delivered++;
    return;
  }
  result.failed++;

  // 达到上限后不会再被选中：留一条 warn 说明放弃，便于顺着事件记录排查
  const latest = await WebhookEventModel.findById(event.id);
  if (latest && latest.attempts >= options.maxAttempts) {
    logger.warn(
      `Webhook 事件达到最大尝试次数，放弃投递 (eventId: ${event.id}, userId: ${event.user_id}, attempts: ${latest.attempts}, error: ${latest.error ?? 'unknown'})`
    );
  }
}

/** 跑一轮投递：取候选、按年龄和退避过滤、顺序逐条处理 */
export async function deliverPendingWebhooks(options: DeliverOptions = {}): Promise<DeliveryResult> {
  const resolved = resolveOptions(options);
  if (running) {
    logger.debug('Webhook 投递：上一轮还没跑完，跳过本轮');
    return { delivered: 0, failed: 0, givenUp: 0, errors: 0, skipped: true };
  }
  running = true;
  try {
    let minEventId = resolved.minEventId;
    if (minEventId === null) {
      minEventId = resolved.maxEventAgeMs > 0 ? await resolveMinEventId(resolved.now(), resolved.maxEventAgeMs) : 0;
    }

    const result: DeliveryResult = { delivered: 0, failed: 0, givenUp: 0, errors: 0, skipped: false };

    // 两条流分开取：等退避的重试事件堆在前面时，不会把排在它们之外的新事件挡住（查询有 limit）
    const [fresh, retries] = await Promise.all([
      collectDueEvents({ attempts: 0, isDue: () => true }, resolved, minEventId),
      collectDueEvents({ minAttempts: 1, isDue: (event, now) => isWebhookRetryDue(event, now) }, resolved, minEventId),
    ]);
    // 同一用户的事件保持顺序，也避免并发打爆对方：按 id 升序顺序逐条发
    const due = [...fresh, ...retries].sort((a, b) => a.id - b.id).slice(0, resolved.limit);

    for (const event of due) {
      try {
        await processEvent(event, resolved, result);
      } catch (error: unknown) {
        result.errors++;
        logger.error(`Webhook 事件处理出错，本轮跳过 (eventId: ${event.id}, userId: ${event.user_id}):`, error);
      }
    }

    // 没事情发生的一轮保持安静，不要每 5 秒刷一条
    if (result.delivered + result.failed + result.givenUp + result.errors > 0) {
      logger.info(
        `Webhook 投递一轮完成: 成功 ${result.delivered}, 失败 ${result.failed}, 放弃 ${result.givenUp}, 出错 ${result.errors}`
      );
    }
    return result;
  } finally {
    running = false;
  }
}

/**
 * 启动投递器：每 intervalMs 跑一轮。intervalMs=0（或负数 / 非法值）→ 返回 null，什么都不做。
 * 第一轮才按年龄上限算 minEventId 并记住：进程重启后最近一个窗口内没发出去的事件能补发，更早的积压不发。
 */
export function startWebhookDelivery(intervalMs?: number, options?: DeliverOptions): NodeJS.Timeout | null {
  const interval = intervalMs ?? env.WEBHOOK_DELIVERY_INTERVAL_MS;
  if (!Number.isFinite(interval) || interval <= 0) {
    logger.info(`Webhook 投递器已关闭 (${interval}ms)`);
    return null;
  }
  const resolved = resolveOptions(options ?? {});
  let minEventId = resolved.minEventId;

  const timer = setInterval(() => {
    void (async () => {
      try {
        if (minEventId === null) {
          minEventId = resolved.maxEventAgeMs > 0 ? await resolveMinEventId(resolved.now(), resolved.maxEventAgeMs) : 0;
        }
        await deliverPendingWebhooks({ ...(options ?? {}), minEventId });
      } catch (error: unknown) {
        // 定时器回调里的异常不能让它冒出去（会让进程退出）
        logger.error('Webhook 投递轮询执行出错:', error);
      }
    })();
  }, interval);

  logger.info(
    `✅ Webhook 投递器已启动，轮询间隔: ${interval}ms，最多尝试: ${resolved.maxAttempts} 次，事件年龄上限: ${resolved.maxEventAgeMs}ms`
  );
  return timer;
}

/** 停止投递器；传 null（投递器没启动）也安全 */
export function stopWebhookDelivery(timer: NodeJS.Timeout | null): void {
  if (timer) {
    clearInterval(timer);
  }
}

export default {
  deliverPendingWebhooks,
  startWebhookDelivery,
  stopWebhookDelivery,
};
