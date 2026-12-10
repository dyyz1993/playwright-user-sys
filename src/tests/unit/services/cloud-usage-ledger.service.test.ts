/**
 * 云端用量流水接入层（recordCloudUsageStart 等）的单测（PR-2b）
 *
 * 核心保证：开记录只对云端会话生效；开记录失败（唯一键冲突等）不上抛，
 * 建会话 / 结算主流程不受影响。
 */
import { describe, it, expect, beforeAll, beforeEach } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { clearAllTables } from '../../helpers/database.js';
import { RemotePricingModel } from '../../../models/remote/remote-pricing.model.js';
import {
  recordCloudUsageStart,
  settleCloudUsage,
  reopenCloudUsage,
} from '../../../services/cloud-usage-ledger.service.js';

describe('云端用量流水接入层', () => {
  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();
    await RemotePricingModel.seedDefaults(db);
  });

  const params = (sessionId: string, overrides: Record<string, unknown> = {}) => ({
    sessionId,
    userId: 1,
    machineId: 'gateway-1',
    schedulingTier: 'fallback',
    remoteProviders: [{ name: 'cf-free', kind: 'cloudflare', maxConcurrent: 3 }],
    providerName: 'cf-free',
    providerSessionId: 'provider-1',
    remoteStartedAtMs: '1765413600000',
    cloudRequested: false,
    ...overrides,
  });

  it('云端会话开一条流水；本地会话（provider 为空）不开', async () => {
    await recordCloudUsageStart(params('ledger-cloud'));
    expect(await db('remote_browser_usage').where({ session_id: 'ledger-cloud' }).first()).toBeTruthy();

    await recordCloudUsageStart(params('ledger-local', { providerName: null }));
    expect(await db('remote_browser_usage').where({ session_id: 'ledger-local' }).first()).toBeUndefined();
  });

  it('开记录失败不上抛（同一会话开两次，唯一键冲突被吞掉），流水还是一条', async () => {
    await recordCloudUsageStart(params('ledger-dup'));
    await expect(recordCloudUsageStart(params('ledger-dup'))).resolves.toBeUndefined();
    const rows = await db('remote_browser_usage').where({ session_id: 'ledger-dup' });
    expect(rows).toHaveLength(1);
  });

  it('关记录只在第一次生效（幂等），失败不上抛', async () => {
    await recordCloudUsageStart(params('ledger-settle'));
    expect(await settleCloudUsage('ledger-settle', 'released')).toBe(true);
    expect(await settleCloudUsage('ledger-settle', 'disconnected')).toBe(false);
    expect(await settleCloudUsage('ledger-local-not-exists', 'released')).toBe(false);
  });

  it('重开只在已有已结流水时生效', async () => {
    await recordCloudUsageStart(params('ledger-reopen'));
    expect(await reopenCloudUsage('ledger-reopen')).toBe(false);
    await settleCloudUsage('ledger-reopen', 'disconnected');
    expect(await reopenCloudUsage('ledger-reopen')).toBe(true);
    const row = await db('remote_browser_usage').where({ session_id: 'ledger-reopen' }).first();
    expect(row.ended_at).toBeNull();
  });
});
