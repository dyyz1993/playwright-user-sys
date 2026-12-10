import { db } from '../../config/database.js';
import { logger } from '@shared/utils/logger.js';
import type { Knex } from 'knex';
import type { RemoteBrowserUsageRow } from '@shared/types/tables.js';
import { toEpochMs } from '../../utils/time.js';
import {
  accumulateDuration,
  ceilToIncrement,
  costMicrosForSeconds,
  fromMicros,
  startOfQuotaDay,
  startOfUtcMonth,
  splitFreeQuota,
  toMicros,
} from './usage-math.js';
import { RemotePricingModel } from './remote-pricing.model.js';
import type { RemoteProviderDescriptor } from '@shared/types/index.js';

/**
 * 云端浏览器用量流水（PR-2b）：一个云端会话一行，开记录在启动成功后、
 * 关记录只在终态结算里做（releaseSession / markDisconnected / markExpired / 机器上报 error）。
 *
 * 运行时长一律用流水表自己记的墙钟（ended_at − 段起点），不拿会话行的 duration 当真
 * （机器上报的「持续时间」是本次连接的时长，保活重连后会偏小）。
 * 同一个会话可能「断开 → 保活期内重连 → 再结束」多次：重开把 ended_at 置空、
 * 段起点拨到重连时刻；再结时累计时长 = 已结合计 + 本段，幂等靠 `WHERE ended_at IS NULL`。
 */

export interface OpenCloudUsageParams {
  sessionId: string;
  userId: number;
  machineId: string | null;
  /** 这台机器自报的 provider 列表（machines.remote_providers 解析后的数组） */
  remoteProviders: RemoteProviderDescriptor[] | null;
  /** 派发时这台机器的调度档位 */
  schedulingTier: string;
  /** 会话行回写的 remote_provider（provider 名）；空 = 不是云端会话，不开记录 */
  providerName: string | null | undefined;
  providerSessionId: string | null | undefined;
  /** 机器端上报的厂商创建时刻（proto int64 在管理端解出来是十进制字符串） */
  remoteStartedAtMs: number | string | undefined;
  /** 请求是否显式 cloud: true */
  cloudRequested: boolean;
}

/** 解析 remote_started_at_ms：十进制字符串 / 数字 → Date；不是有限正数当没有（返回 null） */
export function parseRemoteStartedAt(value: number | string | undefined | null): Date | null {
  const ms = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(ms) || ms <= 0) {
    return null;
  }
  return new Date(ms);
}

/** 从机器自报的 providers 列表里按 name 找 kind；找不到返回 null */
export function resolveProviderKind(
  remoteProviders: RemoteProviderDescriptor[] | null | undefined,
  providerName: string
): string | null {
  if (!Array.isArray(remoteProviders)) {
    return null;
  }
  for (const item of remoteProviders) {
    if (item && item.name === providerName && typeof item.kind === 'string') {
      return item.kind;
    }
  }
  return null;
}

function mapUsageRow(row: RemoteBrowserUsageRow): RemoteBrowserUsageRow {
  return { ...row };
}

export class RemoteUsageModel {
  /**
   * 开记录（createBrowserSession 启动成功后调用）。providerName 为空时不开记录（本地会话 / 旧机器端）；
   * kind 解析不出来按 'unknown' 落库并 warn（价目按 0 算，总览里能看出「未配置价目」）。
   * 价目快照在插入时定格：事后改价不影响这条流水的单价 / 粒度 / 免费额度。
   *
   * @returns 是否开了流水（会话不是云端 / 已经开过返回 false）；插入失败上抛，由调用方吞错
   */
  static async openForSession(params: OpenCloudUsageParams): Promise<boolean> {
    const providerName = (params.providerName ?? '').trim();
    if (!providerName) {
      return false;
    }

    const kind = resolveProviderKind(params.remoteProviders, providerName);
    if (!kind) {
      logger.warn(
        `云端会话的 provider 不在机器自报列表里，价目按 0 记 (provider: ${providerName}, machine: ${params.machineId ?? '-'})`
      );
    }
    const providerKind = kind ?? 'unknown';

    const pricing = providerKind === 'unknown' ? null : await RemotePricingModel.findByKind(providerKind);

    const now = new Date();
    const startedAt = parseRemoteStartedAt(params.remoteStartedAtMs) ?? now;

    await db('remote_browser_usage').insert({
      session_id: params.sessionId,
      user_id: params.userId,
      machine_id: params.machineId,
      provider: providerName,
      provider_kind: providerKind,
      provider_session_id: params.providerSessionId ?? null,
      scheduling_tier: params.schedulingTier || 'primary',
      placement: params.cloudRequested ? 'cloud_only' : 'auto',
      started_at: startedAt,
      segment_started_at: startedAt,
      ended_at: null,
      duration_seconds: 0,
      end_reason: null,
      pricing_id: pricing?.id ?? null,
      unit_price_per_hour: pricing ? Number(pricing.price_per_hour) : 0,
      currency: pricing?.currency ?? 'USD',
      billing_increment_seconds: pricing ? Number(pricing.billing_increment_seconds) || 1 : 1,
      free_daily_seconds: pricing?.free_daily_seconds ?? null,
      free_monthly_seconds: pricing?.free_monthly_seconds ?? null,
      quota_reset_hour_utc: pricing ? Number(pricing.quota_reset_hour_utc) || 0 : 0,
      billable_seconds: 0,
      estimated_cost: 0,
      free_daily_used_seconds: 0,
      free_monthly_used_seconds: 0,
      free_quota_seconds: 0,
      charged_cost: 0,
      created_at: now,
      updated_at: now,
    });

    logger.info(
      `云端用量流水已开 (session: ${params.sessionId}, provider: ${providerName}, kind: ${providerKind}, ` +
        `tier: ${params.schedulingTier}, placement: ${params.cloudRequested ? 'cloud_only' : 'auto'})`
    );
    return true;
  }

  static async findBySessionId(sessionId: string, conn: Knex = db): Promise<RemoteBrowserUsageRow | null> {
    const row = await conn('remote_browser_usage').where({ session_id: sessionId }).first();
    return row ? mapUsageRow(row) : null;
  }

  /**
   * 关记录（终态结算里调用）。SQL 幂等：`WHERE ended_at IS NULL`，关两次只结一次。
   * 传了 trx（终态结算的事务）就复用它，与会话结算同事务提交；没传自己开一个事务
   * （MySQL 下对价目行 forUpdate，避免两家并发结算时把同一份额度抵两遍；sqlite 没有行锁也没关系，写是串行的）。
   *
   * @returns 这次是否真的关了记录（没有流水 / 已结过返回 false）
   */
  static async settleForSession(
    sessionId: string,
    endReason: string,
    options: { trx?: Knex.Transaction | Knex; now?: Date } = {}
  ): Promise<boolean> {
    if (options.trx) {
      return this.settleOn(options.trx, sessionId, endReason, options.now ?? new Date());
    }
    return db.transaction(async (trx) => this.settleOn(trx, sessionId, endReason, options.now ?? new Date()));
  }

  private static async settleOn(conn: Knex, sessionId: string, endReason: string, endedAt: Date): Promise<boolean> {
    const row = await conn('remote_browser_usage').where({ session_id: sessionId }).first();
    if (!row) {
      return false;
    }
    // 幂等：已结过（含并发下另一条路径先结）直接返回
    if (row.ended_at) {
      return false;
    }

    const isMySQL = conn.client.config.client === 'mysql2';
    if (isMySQL && row.provider_kind !== 'unknown') {
      // 同一家 kind 的免费额度抵扣要串行：锁价目行（事务内才有效，没传 trx 时外面已开事务）
      await conn('remote_provider_pricing').where({ provider_kind: row.provider_kind }).forUpdate();
    }

    // 已结过的合计（重开后再结时 duration_seconds 保留着上一段的合计；首结时是 0）
    const previousSeconds = Number(row.duration_seconds) || 0;
    const { durationSeconds } = accumulateDuration(endedAt, row.segment_started_at ?? row.started_at, previousSeconds);
    const incrementSeconds = Number(row.billing_increment_seconds) || 1;
    const billableSeconds = ceilToIncrement(durationSeconds, incrementSeconds);
    const priceMicros = toMicros(row.unit_price_per_hour);
    const estimatedMicros = costMicrosForSeconds(billableSeconds, priceMicros);

    // 免费额度（按快照定格的额度算）：当日 / 当月已抵扣的秒数排除本行自己（重开再结时本行已有旧值）
    const others = await this.sumFreeQuotaUsed(
      conn,
      row.provider_kind,
      Number(row.quota_reset_hour_utc) || 0,
      endedAt,
      row.id
    );
    const snapshotDaily = row.free_daily_seconds === null ? null : Number(row.free_daily_seconds);
    const snapshotMonthly = row.free_monthly_seconds === null ? null : Number(row.free_monthly_seconds);
    const dailyRemaining = snapshotDaily === null ? 0 : Math.max(0, snapshotDaily - (Number(others.daily) || 0));
    const monthlyRemaining =
      snapshotMonthly === null ? 0 : Math.max(0, snapshotMonthly - (Number(others.monthly) || 0));
    const split = splitFreeQuota(billableSeconds, { daily: dailyRemaining, monthly: monthlyRemaining });
    const freeQuotaSeconds = split.dailyUsed + split.monthlyUsed;
    const chargedMicros = costMicrosForSeconds(split.chargedSeconds, priceMicros);

    const affected = await conn('remote_browser_usage')
      .where({ session_id: sessionId })
      .whereNull('ended_at')
      .update({
        ended_at: endedAt,
        duration_seconds: durationSeconds,
        end_reason: endReason,
        billable_seconds: billableSeconds,
        estimated_cost: fromMicros(estimatedMicros),
        free_daily_used_seconds: split.dailyUsed,
        free_monthly_used_seconds: split.monthlyUsed,
        free_quota_seconds: freeQuotaSeconds,
        charged_cost: fromMicros(chargedMicros),
        updated_at: endedAt,
      });

    const settled = Number(affected) > 0;
    if (settled) {
      logger.info(
        `云端用量流水已关 (session: ${sessionId}, kind: ${row.provider_kind}, 时长: ${durationSeconds}秒, ` +
          `计费: ${billableSeconds}秒, 免费抵扣: ${freeQuotaSeconds}秒, 结束原因: ${endReason})`
      );
    }
    return settled;
  }

  /** 某 kind 在窗口内（当日 / 当月）已抵扣的免费秒数，排除 excludeId（重开再结时排除本行旧值） */
  private static async sumFreeQuotaUsed(
    conn: Knex,
    providerKind: string,
    resetHourUtc: number,
    now: Date,
    excludeId: number
  ): Promise<{ daily: number; monthly: number }> {
    // 行归属哪个当日窗口按该行的 started_at 与快照里的重置时刻算（额度口径与预算护栏一致）
    const dayStart = startOfQuotaDay(now, resetHourUtc);
    const monthStart = startOfUtcMonth(now);

    const rows = await conn('remote_browser_usage')
      .where({ provider_kind: providerKind })
      .where('id', '!=', excludeId)
      .where('started_at', '>=', monthStart)
      .select('started_at', 'free_daily_used_seconds', 'free_monthly_used_seconds');

    let daily = 0;
    let monthly = 0;
    for (const item of rows) {
      const startedMs = toEpochMs(item.started_at);
      const inDay = startedMs !== null && startedMs >= dayStart.getTime();
      daily += inDay ? Number(item.free_daily_used_seconds) || 0 : 0;
      monthly += Number(item.free_monthly_used_seconds) || 0;
    }
    return { daily, monthly };
  }

  /**
   * 重开（保活期内重连）：把 ended_at / end_reason 清空、段起点拨到重连时刻，
   * 已结的时长和免费抵扣保留（再结时按「已结合计 + 本段」累加、额度按剩余继续抵）。
   * 幂等：没有已结的流水时不动。
   */
  static async reopenForSession(sessionId: string, now: Date = new Date()): Promise<boolean> {
    const affected = await db('remote_browser_usage').where({ session_id: sessionId }).whereNotNull('ended_at').update({
      ended_at: null,
      end_reason: null,
      segment_started_at: now,
      updated_at: now,
    });
    if (Number(affected) > 0) {
      logger.info(`云端用量流水已重开（保活期内重连）(session: ${sessionId})`);
    }
    return Number(affected) > 0;
  }

  /**
   * 断开后确认是被回收的（markReclaimedAfterDisconnect）：只把已结流水的 end_reason
   * 从 disconnected 改成回收原因，时长 / 计费 / 费用不动（断开时已结算完）。
   * 幂等：只对 end_reason = 'disconnected' 的已结流水生效，重复上报匹配不到就不再改 / 不再打日志。
   */
  static async updateEndReasonAfterReclaim(sessionId: string, reclaimReason: string): Promise<boolean> {
    const affected = await db('remote_browser_usage')
      .where({ session_id: sessionId, end_reason: 'disconnected' })
      .whereNotNull('ended_at')
      .update({ end_reason: reclaimReason, updated_at: new Date() });
    if (Number(affected) > 0) {
      logger.info(`云端用量流水原因已改为回收原因 (session: ${sessionId}, end_reason: ${reclaimReason})`);
    }
    return Number(affected) > 0;
  }

  /**
   * 某 kind 在窗口起点之后的「当日已用」合计（预算护栏与总览共用这一个口径）：
   * 已结流水按 billable_seconds；未结流水按「已结合计（重开过的 accrued）+ 段内运行秒数」
   * 按该行自己的粒度向上取整——不然一个跑了 9 分钟的会话在结束前不算数，期间还会继续往这家派。
   */
  static async sumBillableSecondsSince(providerKind: string, since: Date, now: Date, conn: Knex = db): Promise<number> {
    const settled = await conn('remote_browser_usage')
      .where({ provider_kind: providerKind })
      .whereNotNull('ended_at')
      .where('started_at', '>=', since)
      .sum('billable_seconds as total')
      .first();
    let total = Number(settled?.total ?? 0) || 0;

    const openRows = await conn('remote_browser_usage')
      .where({ provider_kind: providerKind })
      .whereNull('ended_at')
      .where('started_at', '>=', since)
      .select('duration_seconds', 'segment_started_at', 'billing_increment_seconds');
    for (const row of openRows) {
      const segmentStartMs = toEpochMs(row.segment_started_at);
      if (segmentStartMs === null) {
        continue;
      }
      const accrued = Number(row.duration_seconds) || 0;
      const runningSeconds = Math.max(0, (now.getTime() - segmentStartMs) / 1000);
      const increment = Number(row.billing_increment_seconds) || 1;
      total += ceilToIncrement(accrued + runningSeconds, increment);
    }
    return total;
  }
}

export default RemoteUsageModel;
