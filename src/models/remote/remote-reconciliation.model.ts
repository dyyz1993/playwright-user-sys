import { db } from '../../config/database.js';
import type { Knex } from 'knex';
import type { RemoteUsageReconciliationRow } from '@shared/types/tables.js';
import { toMicros, fromMicros } from './usage-math.js';

/**
 * 云端浏览器对账（PR-2b）：管理员把厂商后台的数字抄进来，服务端同时按流水算出
 * 自己的数字（our_seconds = 计费秒数合计，our_cost = 全价费用合计），落差额给页面展示。
 * 同一期同一 kind 一行（unique(period, provider_kind)），重复录入是更新。
 */

export interface ReconciliationPeriod {
  period: string;
  start: Date;
  end: Date;
}

/** 解析对账期：`2026-12` = 当月（UTC），`2026-12-10` = 当日（UTC）；不合法返回 null */
export function parseReconciliationPeriod(period: string): ReconciliationPeriod | null {
  const monthMatch = /^(\d{4})-(\d{2})$/.exec(period);
  if (monthMatch) {
    const year = Number(monthMatch[1]);
    const monthIndex = Number(monthMatch[2]) - 1;
    if (monthIndex < 0 || monthIndex > 11) {
      return null;
    }
    return { period, start: new Date(Date.UTC(year, monthIndex, 1)), end: new Date(Date.UTC(year, monthIndex + 1, 1)) };
  }

  const dayMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(period);
  if (dayMatch) {
    // 日的窗口按 UTC 零点算，与免费额度的「当日」口径一致（quota_reset_hour_utc = 0）
    const parsed = Date.parse(`${period}T00:00:00.000Z`);
    if (Number.isNaN(parsed)) {
      return null;
    }
    return { period, start: new Date(parsed), end: new Date(parsed + 24 * 3600 * 1000) };
  }

  return null;
}

export interface UpsertReconciliationInput {
  period: string;
  providerKind: string;
  reportedSeconds: number | null;
  reportedCost: number | null;
  note: string | null;
  enteredBy: number | null;
}

export class RemoteReconciliationModel {
  static async list(filters: { period?: string } = {}, conn: Knex = db): Promise<RemoteUsageReconciliationRow[]> {
    let query = conn('remote_usage_reconciliation').orderBy('period', 'desc').orderBy('provider_kind', 'asc');
    if (filters.period) {
      query = query.where({ period: filters.period });
    }
    return query.limit(500);
  }

  static async findByPeriodAndKind(
    period: string,
    providerKind: string,
    conn: Knex = db
  ): Promise<RemoteUsageReconciliationRow | null> {
    const row = await conn('remote_usage_reconciliation').where({ period, provider_kind: providerKind }).first();
    return row ?? null;
  }

  /**
   * 录入 / 更新某期某家的厂商数字，同时按流水算 our_seconds / our_cost。
   * upsert 到 unique(period, provider_kind)；返回更新后的行。
   */
  static async upsertWithOurNumbers(
    input: UpsertReconciliationInput,
    window: { start: Date; end: Date }
  ): Promise<RemoteUsageReconciliationRow> {
    const agg = await db('remote_browser_usage')
      .where({ provider_kind: input.providerKind })
      .where('started_at', '>=', window.start)
      .where('started_at', '<', window.end)
      .sum('billable_seconds as seconds')
      .first();
    const ourSeconds = Number(agg?.seconds ?? 0) || 0;

    // 费用按微元累计再转回定点，避免浮点直接 SUM 后展示
    const costRows = await db('remote_browser_usage')
      .where({ provider_kind: input.providerKind })
      .where('started_at', '>=', window.start)
      .where('started_at', '<', window.end)
      .select('estimated_cost');
    let ourCostMicros = 0;
    for (const row of costRows) {
      ourCostMicros += toMicros(row.estimated_cost);
    }
    const ourCost = fromMicros(ourCostMicros);

    const existing = await this.findByPeriodAndKind(input.period, input.providerKind);
    const now = new Date();

    if (existing) {
      await db('remote_usage_reconciliation').where({ id: existing.id }).update({
        our_seconds: ourSeconds,
        our_cost: ourCost,
        reported_seconds: input.reportedSeconds,
        reported_cost: input.reportedCost,
        note: input.note,
        entered_by: input.enteredBy,
        updated_at: now,
      });
    } else {
      await db('remote_usage_reconciliation').insert({
        period: input.period,
        provider_kind: input.providerKind,
        our_seconds: ourSeconds,
        our_cost: ourCost,
        reported_seconds: input.reportedSeconds,
        reported_cost: input.reportedCost,
        entered_by: input.enteredBy,
        note: input.note,
        created_at: now,
        updated_at: now,
      });
    }

    const after = await this.findByPeriodAndKind(input.period, input.providerKind);
    if (!after) {
      throw new Error(`对账记录写入后读不回来 (${input.period} / ${input.providerKind})`);
    }
    return after;
  }
}

export default RemoteReconciliationModel;
