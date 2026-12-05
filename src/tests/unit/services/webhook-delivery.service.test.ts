import { describe, it, expect, beforeAll, beforeEach, afterEach, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { clearAllTables } from '../../helpers/database.js';
import { WebhookEventModel } from '../../../models/webhook-event.model.js';
import { runMigrations } from '../../../models/migrations.js';
import {
  deliverPendingWebhooks,
  startWebhookDelivery,
  stopWebhookDelivery,
  WEBHOOK_RETRY_BACKOFF_MS,
  type DeliverOptions,
} from '../../../services/webhook-delivery.service.js';

/**
 * Webhook 投递器单元测试（#89）
 *
 * webhook_events 走真实 SQLite（验证候选查询 / 年龄过滤 / 落库），用户查询和真正的 HTTP 发送全部 mock。
 * 表没有 user_id 外键，所以不需要真的建用户。
 */

const mockFindById = vi.hoisted(() => vi.fn());
vi.mock('../../../models/user.model.js', () => ({
  UserModel: { findById: (...args: unknown[]) => mockFindById(...args) },
}));

// 只 mock 发包这一层：sendWebhookEvent 本身（协议校验、markDelivered / markFailed）用真实实现
const mockPost = vi.hoisted(() => vi.fn());
vi.mock('../../../utils/webhook-ssrf.js', () => ({
  postWebhook: (...args: unknown[]) => mockPost(...args),
  WebhookTargetError: class WebhookTargetError extends Error {},
}));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;

const GOOD_USER = { id: 1, webhook_url: 'https://hooks.example.com/x' };
const NO_URL_USER = { id: 2, webhook_url: null };

/** 直接插一行事件，created_at / attempts / last_attempt 可控 */
async function insertEvent(row: {
  user_id: number;
  created_at?: Date | string | number;
  attempts?: number;
  last_attempt?: Date | number | null;
  delivered?: boolean;
  error?: string | null;
}): Promise<number> {
  const createdAt = row.created_at ?? new Date();
  const [id] = await db('webhook_events').insert({
    user_id: row.user_id,
    event_type: 'session.created',
    payload: JSON.stringify({ session_id: `s-${Math.random()}` }),
    delivered: row.delivered ?? false,
    attempts: row.attempts ?? 0,
    last_attempt: row.attempts ? (row.last_attempt ?? new Date()) : null,
    error: row.error ?? null,
    created_at: createdAt,
    updated_at: createdAt,
  });
  return id;
}

/**
 * 不经模型解析的原始行：用来断言「一行都没被改写」。
 * SQLite 下布尔列读出来是 0 / 1 而不是 true / false，所以断言一律用真值判断。
 */
async function rawRow(id: number): Promise<Record<string, unknown>> {
  const row = await db('webhook_events').where({ id }).first();
  return row as unknown as Record<string, unknown>;
}

/** 注入的「现在」，由各用例的 options.now 交给投递器。模型里的 last_attempt 用真实 new Date() 写库，所以依赖 last_attempt 的用例要用 syncNow 对齐 */
let nowMs: number;

/** 把注入的时钟重新对到真实时钟 + offset（模型用真实时钟写 last_attempt，退避要相对它算） */
function syncNow(offsetMs: number): void {
  nowMs = Date.now() + offsetMs;
}

function okResponse() {
  return { ok: true, status: 200, errorText: '' };
}

describe('WebhookDeliveryService', () => {
  let options: DeliverOptions;

  /** 用当前时钟和默认上限跑一轮；extra 覆盖个别参数 */
  const run = (extra: Partial<DeliverOptions> = {}) => deliverPendingWebhooks({ ...options, ...extra });

  beforeAll(async () => {
    await initDatabase();
    // 单测库由 migrations/ 下的 knex 迁移建表，那版 webhook_events 没有 user_id / delivered / attempts / last_attempt / error；
    // 这里对齐成运行时的结构（src/models/migrations.ts，管理端启动时走的就是它）
    if (!(await db.schema.hasColumn('webhook_events', 'attempts'))) {
      await db.schema.dropTable('webhook_events');
      await runMigrations();
    }
  });

  beforeEach(async () => {
    await clearAllTables();
    vi.clearAllMocks();
    nowMs = Date.now();
    options = { maxAttempts: 5, maxEventAgeMs: HOUR, limit: 20, now: () => nowMs };
    mockFindById.mockResolvedValue(GOOD_USER);
    mockPost.mockResolvedValue(okResponse());
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe('startWebhookDelivery / stopWebhookDelivery', () => {
    it('WD-01 间隔为 0：返回 null，不设定时器，也不发任何请求', async () => {
      vi.useFakeTimers();
      await insertEvent({ user_id: 1, created_at: new Date(nowMs - 1000) });

      const timer = startWebhookDelivery(0, options);

      expect(timer).toBeNull();
      expect(vi.getTimerCount()).toBe(0);
      await vi.advanceTimersByTimeAsync(HOUR);
      expect(mockPost).not.toHaveBeenCalled();
    });

    it('WD-07 启动前创建、但在年龄窗口内的未投递事件会被补发（毫秒数和文本两种 created_at 形态）', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(nowMs);
      // knex 把 Date 存成毫秒数；CURRENT_TIMESTAMP / 手工 SQL 写入的是不带时区的文本（按 UTC 解析）
      const asNumber = await insertEvent({ user_id: 1, created_at: new Date(nowMs - 30 * MINUTE) });
      const asText = await insertEvent({
        user_id: 1,
        created_at: new Date(nowMs - 59 * MINUTE).toISOString().slice(0, 19).replace('T', ' '),
      });
      // 窗口外的历史积压不补发
      const tooOld = await insertEvent({ user_id: 1, created_at: new Date(nowMs - 2 * HOUR) });
      const tooOldBefore = await rawRow(tooOld);

      const timer = startWebhookDelivery(5000, options);
      expect(timer).not.toBeNull();
      await vi.advanceTimersByTimeAsync(5000);
      stopWebhookDelivery(timer);

      expect((await WebhookEventModel.findById(asNumber))?.delivered).toBeTruthy();
      expect((await WebhookEventModel.findById(asText))?.delivered).toBeTruthy();
      expect(mockPost).toHaveBeenCalledTimes(2);
      expect(await rawRow(tooOld)).toEqual(tooOldBefore);
    });

    it('窗口内没有任何未投递事件时，定时器照常启动，只是什么都不发', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(nowMs);
      await insertEvent({ user_id: 1, created_at: new Date(nowMs - 3 * HOUR) });

      const timer = startWebhookDelivery(1000, options);
      await vi.advanceTimersByTimeAsync(3000);
      stopWebhookDelivery(timer);

      expect(mockPost).not.toHaveBeenCalled();
      expect(mockLogger.warn).not.toHaveBeenCalled();
    });

    it('WD-13 启动时窗口内没有待投递的事件（只剩历史积压），之后新建的事件照常投递', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(nowMs);
      const backlog = await insertEvent({ user_id: 1, created_at: new Date(nowMs - 3 * HOUR) });
      await insertEvent({ user_id: 1, created_at: new Date(nowMs - 90 * MINUTE), delivered: true, attempts: 1 });
      const backlogBefore = await rawRow(backlog);

      const timer = startWebhookDelivery(1000, options);
      // 第一轮：窗口内没有待投递的，什么都不发
      await vi.advanceTimersByTimeAsync(1000);
      expect(mockPost).not.toHaveBeenCalled();

      // 启动之后新建的事件必须还能被选中：minEventId 不能停在一个永远达不到的 id 上
      const fresh = await insertEvent({ user_id: 1 });
      await vi.advanceTimersByTimeAsync(1000);
      stopWebhookDelivery(timer);

      expect(mockPost).toHaveBeenCalledTimes(1);
      expect((await WebhookEventModel.findById(fresh))?.delivered).toBeTruthy();
      expect(await rawRow(backlog)).toEqual(backlogBefore);
    });

    it('WD-14 表里一条事件都没有时启动，之后新建的事件照常投递', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(nowMs);

      const timer = startWebhookDelivery(1000, options);
      await vi.advanceTimersByTimeAsync(1000);

      const fresh = await insertEvent({ user_id: 1 });
      await vi.advanceTimersByTimeAsync(1000);
      stopWebhookDelivery(timer);

      expect(mockPost).toHaveBeenCalledTimes(1);
      expect((await WebhookEventModel.findById(fresh))?.delivered).toBeTruthy();
    });

    it('WD-15 启动之后、第一轮之前就落库的新事件不会被年龄起点漏掉', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(nowMs);
      await insertEvent({ user_id: 1, created_at: new Date(nowMs - 2 * HOUR), delivered: true, attempts: 1 });

      const timer = startWebhookDelivery(1000, options);
      // 还没到第一轮，新事件已经落库：它的 id 就是当时的最大 id
      const early = await insertEvent({ user_id: 1 });
      await vi.advanceTimersByTimeAsync(1000);
      stopWebhookDelivery(timer);

      expect(mockPost).toHaveBeenCalledTimes(1);
      expect((await WebhookEventModel.findById(early))?.delivered).toBeTruthy();
    });

    it('stopWebhookDelivery 之后不再投递；传 null 也不报错', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(nowMs);
      await insertEvent({ user_id: 1, created_at: new Date(nowMs - 1000) });

      const timer = startWebhookDelivery(1000, options);
      stopWebhookDelivery(timer);
      expect(() => stopWebhookDelivery(null)).not.toThrow();
      await vi.advanceTimersByTimeAsync(5000);

      expect(mockPost).not.toHaveBeenCalled();
    });
  });

  describe('deliverPendingWebhooks', () => {
    it('WD-02 新事件第一轮就投递：delivered=true、attempts=1', async () => {
      const id = await insertEvent({ user_id: 1, created_at: new Date(nowMs - 1000) });

      const result = await run();

      expect(result).toMatchObject({ delivered: 1, failed: 0, givenUp: 0, errors: 0, skipped: false });
      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(mockPost.mock.calls[0][0]).toEqual(new URL(GOOD_USER.webhook_url));
      const event = await WebhookEventModel.findById(id);
      expect(event?.delivered).toBeTruthy();
      expect(event?.attempts).toBe(1);
      expect(event?.error).toBeNull();

      // 已投递的不会再被选中
      expect((await run()).delivered).toBe(0);
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('WD-03 投递失败：attempts=1，30 秒退避没到不重试，到了才重试', async () => {
      const id = await insertEvent({ user_id: 1, created_at: new Date(nowMs - 1000) });
      mockPost.mockResolvedValue({ ok: false, status: 500, errorText: 'boom' });

      const first = await run();
      expect(first).toMatchObject({ delivered: 0, failed: 1 });
      let event = await WebhookEventModel.findById(id);
      expect(event?.attempts).toBe(1);
      expect(event?.delivered).toBeFalsy();
      expect(event?.error).toContain('HTTP 500');

      // 距上次尝试还差 1 秒满 30 秒：没到点
      syncNow(WEBHOOK_RETRY_BACKOFF_MS[0] - SECOND);
      expect((await run()).delivered).toBe(0);
      expect(mockPost).toHaveBeenCalledTimes(1);

      // 满 30 秒：重试，这次对方恢复
      mockPost.mockResolvedValue(okResponse());
      syncNow(WEBHOOK_RETRY_BACKOFF_MS[0] + SECOND);
      const second = await run();
      expect(second).toMatchObject({ delivered: 1, failed: 0 });
      expect(mockPost).toHaveBeenCalledTimes(2);
      event = await WebhookEventModel.findById(id);
      expect(event?.attempts).toBe(2);
      expect(event?.delivered).toBeTruthy();
    });

    it('WD-04 达到最大次数后不再被选中，并打一条说明放弃的 warn', async () => {
      const maxAttempts = 2;
      const id = await insertEvent({ user_id: 1, created_at: new Date(nowMs - 1000) });
      mockPost.mockResolvedValue({ ok: false, status: 503, errorText: 'down' });

      expect((await run({ maxAttempts })).failed).toBe(1);
      syncNow(WEBHOOK_RETRY_BACKOFF_MS[0] + SECOND);
      const last = await run({ maxAttempts });
      expect(last).toMatchObject({ failed: 1, givenUp: 0 });

      const final = await WebhookEventModel.findById(id);
      expect(final?.attempts).toBe(2);
      expect(final?.delivered).toBeFalsy();
      expect(final?.error).toContain('HTTP 503');
      const warn = mockLogger.warn.mock.calls.map((call) => String(call[0])).join('\n');
      expect(warn).toContain(String(id));
      expect(warn).toContain('userId: 1');
      expect(warn).toContain('HTTP 503');

      // 再跑多少轮都不会碰它
      syncNow(DAY);
      expect((await run({ maxAttempts })).delivered + (await run({ maxAttempts })).failed).toBe(0);
      expect(mockPost).toHaveBeenCalledTimes(2);
    });

    it('WD-05 超过年龄上限的事件永不投递，也不被改写；正好等于上限的还在窗口内', async () => {
      const tooOld = await insertEvent({ user_id: 1, created_at: new Date(nowMs - HOUR - 1) });
      const tooOldBefore = await rawRow(tooOld);
      const onEdge = await insertEvent({ user_id: 1, created_at: new Date(nowMs - HOUR) });

      const result = await run();

      expect(result.delivered).toBe(1);
      expect((await WebhookEventModel.findById(onEdge))?.delivered).toBeTruthy();
      expect(await rawRow(tooOld)).toEqual(tooOldBefore);

      // 经定时器跑也一样（minEventId 把它挡在查询之外）
      vi.useFakeTimers();
      vi.setSystemTime(nowMs);
      const timer = startWebhookDelivery(1000, options);
      await vi.advanceTimersByTimeAsync(3500);
      stopWebhookDelivery(timer);
      expect(mockPost).toHaveBeenCalledTimes(1);
      expect(await rawRow(tooOld)).toEqual(tooOldBefore);
    });

    it('WD-06 年龄上限为 0：旧积压也会投递', async () => {
      const old = await insertEvent({ user_id: 1, created_at: new Date(nowMs - 30 * 24 * HOUR) });
      const older = await insertEvent({
        user_id: 1,
        created_at: new Date(nowMs - 90 * 24 * HOUR).toISOString().slice(0, 19).replace('T', ' '),
      });

      expect((await run({ maxEventAgeMs: 0 })).delivered).toBe(2);
      expect((await WebhookEventModel.findById(old))?.delivered).toBeTruthy();
      expect((await WebhookEventModel.findById(older))?.delivered).toBeTruthy();
    });

    it('WD-08 用户没有 webhook_url（或用户已不存在）：立刻放弃，没有发出请求', async () => {
      const noUrl = await insertEvent({ user_id: 2, created_at: new Date(nowMs - 1000) });
      const gone = await insertEvent({ user_id: 3, created_at: new Date(nowMs - 1000) });
      mockFindById.mockImplementation(async (id: number) => {
        if (id === 2) return NO_URL_USER;
        if (id === 3) return null;
        return GOOD_USER;
      });

      const result = await run();

      expect(result).toMatchObject({ delivered: 0, givenUp: 2, failed: 0 });
      expect(mockPost).not.toHaveBeenCalled();
      for (const id of [noUrl, gone]) {
        const event = await WebhookEventModel.findById(id);
        expect(event?.delivered).toBeFalsy();
        expect(event?.attempts).toBe(5);
        expect(event?.error).toContain('未配置 webhook_url');
        expect(event?.last_attempt).not.toBeNull();
      }
      // 放弃后不再被选中
      expect((await run()).givenUp).toBe(0);
    });

    it('WD-09a 多条被放弃的事件不会饿死后面的新事件（查询有 limit）', async () => {
      for (let i = 0; i < 5; i++) {
        await insertEvent({ user_id: 2, created_at: new Date(nowMs - 10_000 + i) });
      }
      const fresh = await insertEvent({ user_id: 1, created_at: new Date(nowMs - 1000) });
      mockFindById.mockImplementation(async (id: number) => (id === 2 ? NO_URL_USER : GOOD_USER));

      const first = await run({ limit: 3 });
      expect(first).toMatchObject({ givenUp: 3, delivered: 0 });
      const second = await run({ limit: 3 });
      expect(second).toMatchObject({ givenUp: 2, delivered: 1 });
      expect((await WebhookEventModel.findById(fresh))?.delivered).toBeTruthy();
    });

    it('WD-09b 等退避的重试事件堆在前面时，新事件照样投递', async () => {
      let firstRetry = 0;
      for (let i = 0; i < 6; i++) {
        firstRetry =
          (await insertEvent({
            user_id: 1,
            created_at: new Date(nowMs - 20_000 + i),
            attempts: 1,
            last_attempt: nowMs - 1000,
          })) ?? firstRetry;
      }
      const fresh = await insertEvent({ user_id: 1, created_at: new Date(nowMs - 1000) });
      const blockedBefore = await rawRow(firstRetry);

      const result = await run({ limit: 3 });

      expect(result).toMatchObject({ delivered: 1, failed: 0 });
      expect((await WebhookEventModel.findById(fresh))?.delivered).toBeTruthy();
      expect(await rawRow(firstRetry)).toEqual(blockedBefore);
      expect(mockPost).toHaveBeenCalledTimes(1);
    });

    it('WD-10 上一轮没跑完时下一轮被跳过', async () => {
      await insertEvent({ user_id: 1, created_at: new Date(nowMs - 1000) });
      let release: () => void = () => undefined;
      const gate = new Promise<void>((resolve) => {
        release = resolve;
      });
      // 第一条事件的 HTTP 请求挂在闸门上，放开之前这一轮一直「没跑完」
      mockPost.mockImplementationOnce(() => gate.then(() => okResponse()));

      const running = run();
      const skipped = await run();
      expect(skipped.skipped).toBe(true);
      expect(skipped.delivered).toBe(0);

      release();
      expect((await running).delivered).toBe(1);

      // 跑完后恢复
      await insertEvent({ user_id: 1, created_at: new Date(nowMs - 1000) });
      expect((await run()).delivered).toBe(1);
    });

    it('WD-11 退避时间表四档边界（30s / 2min / 10min / 1h），超出取最后一档', async () => {
      expect(WEBHOOK_RETRY_BACKOFF_MS).toEqual([30 * SECOND, 2 * MINUTE, 10 * MINUTE, HOUR]);

      const cases: Array<[attempts: number, waitMs: number]> = [
        [1, 30 * SECOND],
        [2, 2 * MINUTE],
        [3, 10 * MINUTE],
        [4, HOUR],
        [5, HOUR], // maxAttempts 调大时，第 6 次尝试仍按最后一档
        [9, HOUR],
      ];
      for (const [attempts, waitMs] of cases) {
        vi.clearAllMocks();
        mockPost.mockResolvedValue(okResponse());
        await clearAllTables();
        const id = await insertEvent({ user_id: 1, attempts, last_attempt: nowMs - (waitMs - 1) });
        // 上限调大到 20：只验证退避时间表，不让 attempts=5 / 9 的行被默认上限 5 挡在候选之外
        const dueRun = () => run({ maxAttempts: 20 });

        // 差 1 毫秒没到点
        expect((await dueRun()).delivered, `attempts=${attempts} 未到点`).toBe(0);
        expect(mockPost, `attempts=${attempts} 未到点`).not.toHaveBeenCalled();

        // 到点
        nowMs += 1;
        expect((await dueRun()).delivered, `attempts=${attempts} 到点`).toBe(1);
        expect((await WebhookEventModel.findById(id))?.attempts).toBe(attempts + 1);
      }
    });

    it('WD-12 单条事件处理抛错不影响同轮其它事件，定时器继续工作', async () => {
      vi.useFakeTimers();
      vi.setSystemTime(nowMs);
      const broken = await insertEvent({ user_id: 9, created_at: new Date(nowMs - 2000) });
      const second = await insertEvent({ user_id: 1, created_at: new Date(nowMs - 1000) });
      // 坏用户的事件每次查用户都抛错（模拟数据库 / 驱动异常），同轮里排在它后面的事件照常处理
      mockFindById.mockImplementation(async (id: number) => {
        if (id === 9) throw new Error('db down');
        return GOOD_USER;
      });

      const timer = startWebhookDelivery(1000, options);
      expect(timer).not.toBeNull();
      await vi.advanceTimersByTimeAsync(1000);

      expect(mockPost).toHaveBeenCalledTimes(1);
      expect((await WebhookEventModel.findById(second))?.delivered).toBeTruthy();
      expect(mockLogger.error).toHaveBeenCalled();
      const message = mockLogger.error.mock.calls.map((call) => call.join(' ')).join('\n');
      expect(message).toContain('db down');

      // 定时器没死：下一轮新事件照常投递
      const third = await insertEvent({ user_id: 1, created_at: new Date(nowMs + 500) });
      nowMs += 1500;
      await vi.advanceTimersByTimeAsync(1000);
      stopWebhookDelivery(timer);

      expect((await WebhookEventModel.findById(third))?.delivered).toBeTruthy();
      expect(mockPost).toHaveBeenCalledTimes(2);
      // 出错的事件行没被改写，下一轮还会重试
      const brokenRow = await rawRow(broken);
      expect(brokenRow.attempts).toBe(0);
      expect(brokenRow.delivered).toBeFalsy();
    });

    it('没有事情发生的一轮保持安静（不打汇总日志）', async () => {
      await insertEvent({ user_id: 1, created_at: new Date(nowMs - 1000) });

      await run();
      vi.clearAllMocks();
      await run();

      expect(mockLogger.info).not.toHaveBeenCalled();
      expect(mockLogger.warn).not.toHaveBeenCalled();
      expect(mockLogger.error).not.toHaveBeenCalled();
    });

    it('minEventId：显式给定时只看该 id 起的事件', async () => {
      const excluded = await insertEvent({ user_id: 1, created_at: new Date(nowMs - 2000) });
      const included = await insertEvent({ user_id: 1, created_at: new Date(nowMs - 1000) });

      const result = await run({ minEventId: included });

      expect(result.delivered).toBe(1);
      expect((await WebhookEventModel.findById(excluded))?.attempts).toBe(0);
      expect((await WebhookEventModel.findById(included))?.delivered).toBeTruthy();
    });
  });

  describe('WebhookEventModel 放弃 / 候选查询', () => {
    it('giveUp：attempts 写成上限、delivered 仍为 false、error / last_attempt / updated_at 都写上', async () => {
      const id = await insertEvent({ user_id: 2, created_at: new Date(nowMs - 1000) });
      const before = await rawRow(id);

      await WebhookEventModel.giveUp(id, 5, '用户未配置 webhook_url，已放弃投递');

      const after = await rawRow(id);
      expect(after.delivered).toBeFalsy();
      expect(after.attempts).toBe(5);
      expect(after.error).toBe('用户未配置 webhook_url，已放弃投递');
      expect(after.last_attempt).not.toBeNull();
      expect(after.updated_at).not.toEqual(before.updated_at);
    });

    it('findDeliveryCandidates：delivered=false、attempts < 上限、id >= minEventId，按 id 升序', async () => {
      const delivered = await insertEvent({ user_id: 1, delivered: true, attempts: 1 });
      const hit = await insertEvent({ user_id: 1, attempts: 0 });
      const hit2 = await insertEvent({ user_id: 1, attempts: 2 });
      const exhausted = await insertEvent({ user_id: 1, attempts: 3 });
      const givenUp = await insertEvent({ user_id: 1, attempts: 9 });
      const untouchedBefore = await Promise.all([delivered, exhausted, givenUp].map((id) => rawRow(id)));

      const all = await WebhookEventModel.findDeliveryCandidates({ maxAttempts: 3, minEventId: 0, limit: 10 });
      expect(all.map((event) => event.id)).toEqual([hit, hit2]);

      const limited = await WebhookEventModel.findDeliveryCandidates({ maxAttempts: 10, minEventId: 0, limit: 2 });
      expect(limited.map((event) => event.id)).toEqual([hit, hit2]);

      const fromHit2 = await WebhookEventModel.findDeliveryCandidates({
        maxAttempts: 3,
        minEventId: hit2,
        limit: 10,
      });
      expect(fromHit2.map((event) => event.id)).toEqual([hit2]);
      // 不该被选中的行一行都没动
      expect(await Promise.all([delivered, exhausted, givenUp].map((id) => rawRow(id)))).toEqual(untouchedBefore);
    });
  });
});
