import { db } from '../../config/database.js';
import { logger } from '@shared/utils/logger.js';
import type { Knex } from 'knex';
import type { RemoteProviderPricingRow } from '@shared/types/tables.js';

/**
 * 云端浏览器价目（PR-2b）：每个 provider kind 一行，管理员可改，改过以库为准。
 *
 * 内置默认值只在「库里没有这个 kind」时补种（迁移时调用 seedDefaultRemotePricing），
 * 管理员改过 / 删过的行不会被覆盖回默认值。
 */

export interface PricingUpsertPatch {
  displayName?: string;
  currency?: string;
  pricePerHour?: number;
  billingIncrementSeconds?: number;
  freeDailySeconds?: number | null;
  freeMonthlySeconds?: number | null;
  quotaResetHourUtc?: number;
  dailyBudgetSeconds?: number | null;
  sourceUrl?: string | null;
  notes?: string | null;
}

/** 价目种子（出处见 cloud-browser-design/02-厂商计费与用量接口调研.md，2026-12-10 核对） */
/** 默认价目种子：迁移补种与端到端造数的「价目重置」共用这一份（唯一来源） */
export const PRICING_SEEDS: Array<{
  kind: string;
  displayName: string;
  currency: string;
  pricePerHour: number;
  increment: number;
  freeDaily: number | null;
  freeMonthly: number | null;
  resetHour: number;
  budget: number | null;
  sourceUrl: string | null;
  notes: string;
}> = [
  {
    kind: 'cloudflare',
    displayName: 'Cloudflare Browser Run',
    currency: 'USD',
    pricePerHour: 0.09,
    increment: 1,
    freeDaily: 600,
    freeMonthly: null,
    resetHour: 0,
    // 免费档每天 10 分钟：预算护栏按同一数字在派发前拦截，避免 429 打到网关
    budget: 600,
    sourceUrl: 'https://developers.cloudflare.com/browser-run/pricing/',
    notes: '免费档：每天 10 分钟、UTC 零点重置；付费档每月含 10 小时，超出 $0.09/小时',
  },
  {
    kind: 'hyperbrowser',
    displayName: 'Hyperbrowser',
    currency: 'USD',
    pricePerHour: 0.1,
    increment: 1,
    freeDaily: null,
    // 5,000 credits/月 = 50 浏览器小时 = 180,000 秒（2026-12-10 实测月刷新）
    freeMonthly: 180000,
    resetHour: 0,
    budget: null,
    sourceUrl: 'https://www.hyperbrowser.ai/docs/api-reference/get-team-credit-info',
    notes: '100 credits = 1 浏览器小时，不取整；免费 5,000 credits/月（约 50 小时）',
  },
  {
    kind: 'browserbase',
    displayName: 'Browserbase',
    currency: 'USD',
    pricePerHour: 0.12,
    increment: 1,
    freeDaily: null,
    freeMonthly: null,
    resetHour: 0,
    budget: null,
    sourceUrl: 'https://docs.browserbase.com/account/billing/plans',
    notes: 'Developer 档 $0.12/小时，按毫秒计费；未实测',
  },
  {
    kind: 'browser-use',
    displayName: 'Browser Use Cloud',
    currency: 'USD',
    pricePerHour: 0.06,
    increment: 60,
    freeDaily: null,
    freeMonthly: null,
    resetHour: 0,
    budget: null,
    sourceUrl: 'https://docs.browser-use.com/cloud/api-v3/billing/get-account-billing',
    notes: '按分钟计费、1 分钟起',
  },
  {
    kind: 'steel',
    displayName: 'Steel',
    currency: 'USD',
    pricePerHour: 0.1,
    increment: 1,
    freeDaily: null,
    freeMonthly: null,
    resetHour: 0,
    budget: null,
    sourceUrl: 'https://steel.dev/docs/production/session-cost',
    notes: '按秒向上取整；$30 一次性额度（90 天内有效）；未实测',
  },
  {
    kind: 'kernel',
    displayName: 'Kernel',
    currency: 'USD',
    pricePerHour: 0.06,
    increment: 1,
    freeDaily: null,
    freeMonthly: 300000,
    resetHour: 0,
    budget: null,
    sourceUrl: 'https://kernel.sh/docs/info/pricing',
    notes: '免费档每月 $5 credits（约 300,000 秒 headless）；未实测',
  },
  {
    kind: 'browserless',
    displayName: 'Browserless',
    currency: 'USD',
    pricePerHour: 0,
    increment: 30,
    freeDaily: null,
    freeMonthly: 30000,
    resetHour: 0,
    budget: null,
    sourceUrl: 'https://www.browserless.io/pricing',
    notes:
      '暂不受支持：机器端配置层已拒绝 kind=browserless（2026-12 实测每条连接新开一个浏览器，与会话模型不兼容），此行仅留档、不会派到。免费档 1,000 units/月、单会话最长 2 分钟；粒度 30 秒为推断（unit 口径，不足一个 unit 的取整未查到），单价待定',
  },
  {
    kind: 'static-ws',
    displayName: '自建浏览器（静态 WS）',
    currency: 'USD',
    pricePerHour: 0,
    increment: 1,
    freeDaily: null,
    freeMonthly: null,
    resetHour: 0,
    budget: null,
    sourceUrl: null,
    notes: '自己的浏览器，不计费',
  },
];

function mapRow(row: RemoteProviderPricingRow): RemoteProviderPricingRow {
  return row;
}

export class RemotePricingModel {
  /** 价目全表（管理端展示与预算护栏共用），按 kind 升序 */
  static async list(conn: Knex = db): Promise<RemoteProviderPricingRow[]> {
    const rows = await conn('remote_provider_pricing').orderBy('provider_kind', 'asc');
    return rows.map(mapRow);
  }

  static async findByKind(kind: string, conn: Knex = db): Promise<RemoteProviderPricingRow | null> {
    const row = await conn('remote_provider_pricing').where({ provider_kind: kind }).first();
    return row ?? null;
  }

  /**
   * 改价目（upsert）：只更新传入的字段，其余保持原值；行不存在时建出全量字段。
   * updatedBy 记管理员 id，写审计由服务层负责（改前改后要在 details 里能对出来）。
   */
  static async upsert(
    kind: string,
    patch: PricingUpsertPatch,
    updatedBy: number | null
  ): Promise<RemoteProviderPricingRow> {
    await db.transaction(async (trx) => {
      const existing = await trx('remote_provider_pricing').where({ provider_kind: kind }).first();
      const now = new Date();

      if (!existing) {
        await trx('remote_provider_pricing').insert({
          provider_kind: kind,
          display_name: patch.displayName ?? kind,
          currency: patch.currency ?? 'USD',
          price_per_hour: patch.pricePerHour ?? 0,
          billing_increment_seconds: patch.billingIncrementSeconds ?? 1,
          free_daily_seconds: patch.freeDailySeconds ?? null,
          free_monthly_seconds: patch.freeMonthlySeconds ?? null,
          quota_reset_hour_utc: patch.quotaResetHourUtc ?? 0,
          daily_budget_seconds: patch.dailyBudgetSeconds ?? null,
          source_url: patch.sourceUrl ?? null,
          notes: patch.notes ?? null,
          updated_by: updatedBy,
          created_at: now,
          updated_at: now,
        });
        return;
      }

      const update: Record<string, unknown> = { updated_by: updatedBy, updated_at: now };
      if (patch.displayName !== undefined) update.display_name = patch.displayName;
      if (patch.currency !== undefined) update.currency = patch.currency;
      if (patch.pricePerHour !== undefined) update.price_per_hour = patch.pricePerHour;
      if (patch.billingIncrementSeconds !== undefined) update.billing_increment_seconds = patch.billingIncrementSeconds;
      if (patch.freeDailySeconds !== undefined) update.free_daily_seconds = patch.freeDailySeconds;
      if (patch.freeMonthlySeconds !== undefined) update.free_monthly_seconds = patch.freeMonthlySeconds;
      if (patch.quotaResetHourUtc !== undefined) update.quota_reset_hour_utc = patch.quotaResetHourUtc;
      if (patch.dailyBudgetSeconds !== undefined) update.daily_budget_seconds = patch.dailyBudgetSeconds;
      if (patch.sourceUrl !== undefined) update.source_url = patch.sourceUrl;
      if (patch.notes !== undefined) update.notes = patch.notes;

      await trx('remote_provider_pricing').where({ provider_kind: kind }).update(update);
    });

    const after = await this.findByKind(kind);
    if (!after) {
      throw new Error(`价目更新后读不回来 (${kind})`);
    }
    return after;
  }

  /** 迁移时补种默认价目：只补库里没有的 kind，已存在的行（含管理员改过的）一律不动 */
  static async seedDefaults(dbInstance: Knex = db): Promise<void> {
    for (const seed of PRICING_SEEDS) {
      const exists = await dbInstance('remote_provider_pricing').where({ provider_kind: seed.kind }).first();
      if (exists) {
        continue;
      }
      const now = new Date();
      await dbInstance('remote_provider_pricing').insert({
        provider_kind: seed.kind,
        display_name: seed.displayName,
        currency: seed.currency,
        price_per_hour: seed.pricePerHour,
        billing_increment_seconds: seed.increment,
        free_daily_seconds: seed.freeDaily,
        free_monthly_seconds: seed.freeMonthly,
        quota_reset_hour_utc: seed.resetHour,
        daily_budget_seconds: seed.budget,
        source_url: seed.sourceUrl,
        notes: seed.notes,
        updated_by: null,
        created_at: now,
        updated_at: now,
      });
      logger.info(`✅ 已补种云端浏览器默认价目: ${seed.kind}`);
    }
  }
}

export default RemotePricingModel;
