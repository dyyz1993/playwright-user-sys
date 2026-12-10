/**
 * 云端会话兜底清理（swept）的 DB 级单测（PR-2b）
 *
 * 覆盖：候选条件（remote / 非终态 / end_time 为空 / start_time 早于 60 分钟）；
 * 机器心跳列表里还有的会话不动；结算走现有超时路径（expired + 原因 swept），流水同因关闭。
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { clearAllTables } from '../../helpers/database.js';
import { hashPassword } from '../../../utils/auth.js';
import { UserModel } from '../../../models/user.model.js';
import { UserRole, UserStatus, SessionStatus } from '../../../shared/types/index.js';
import { RemoteUsageModel } from '../../../models/remote/remote-usage.model.js';
import { sweepStaleRemoteSessions } from '../../../services/cloud-usage-sweeper.service.js';
import {
  noteHeartbeatSessionList,
  resetHeartbeatTracker,
} from '../../../services/machine-heartbeat-tracker.service.js';

vi.mock('../../../utils/webhook.js', () => ({
  createWebhookEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../services/machine-grpc/index.js', () => ({
  connectionManager: {
    isConnected: vi.fn(() => false),
    closeBrowser: vi.fn(),
    getAllConnectedMachines: vi.fn(() => []),
  },
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const NOW = new Date('2026-12-10T12:00:00.000Z');

async function seedFixtures(): Promise<{ userId: number }> {
  const password = await hashPassword('password123');
  const user = await UserModel.create({
    username: `sweep_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    password,
    role: UserRole.USER,
    status: UserStatus.ACTIVE,
    credits: 100,
  });
  if (!user) throw new Error('failed to create user');

  await db('machines').insert({
    id: 'gw-sweep',
    hostname: 'gw',
    ip: '127.0.0.1',
    instance_count: 1,
    max_instances: 10,
    backend_type: 'remote',
    scheduling_tier: 'fallback',
    status: 'online',
    last_seen: new Date(),
    created_at: new Date(),
    updated_at: new Date(),
  });

  return { userId: user.id };
}

async function seedRemoteSession(sessionId: string, userId: number, startedAt: Date): Promise<void> {
  await db('sessions').insert({
    id: sessionId,
    user_id: userId,
    machine_id: 'gw-sweep',
    status: SessionStatus.CONNECTED,
    options: '{}',
    backend_type: 'remote',
    remote_provider: 'cf-free',
    start_time: startedAt,
    end_time: null,
    duration: 0,
    credits_used: 1,
    created_at: startedAt,
    updated_at: startedAt,
  });
  await RemoteUsageModel.openForSession({
    sessionId,
    userId,
    machineId: 'gw-sweep',
    remoteProviders: [{ name: 'cf-free', kind: 'cloudflare', maxConcurrent: 3 }],
    schedulingTier: 'fallback',
    providerName: 'cf-free',
    providerSessionId: 'provider-1',
    remoteStartedAtMs: startedAt.getTime(),
    cloudRequested: false,
  });
}

describe('云端会话兜底清理（swept）', () => {
  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();
    resetHeartbeatTracker();
  });

  it('过期的云端会话被结算（expired + swept），流水同因关闭；本地会话不动', async () => {
    const { userId } = await seedFixtures();
    const stale = new Date(NOW.getTime() - 2 * 3600 * 1000);
    await seedRemoteSession('sweep-remote-1', userId, stale);

    // 本地的过期会话不在清理范围
    await db('sessions').insert({
      id: 'sweep-local-1',
      user_id: userId,
      machine_id: 'gw-sweep',
      status: SessionStatus.CONNECTED,
      options: '{}',
      backend_type: 'local',
      start_time: stale,
      end_time: null,
      duration: 0,
      credits_used: 1,
      created_at: stale,
      updated_at: stale,
    });

    // 机器端确认过活跃列表为空（列表已知且不含它）→ 可以清
    noteHeartbeatSessionList('gw-sweep', []);

    const swept = await sweepStaleRemoteSessions({ now: NOW });
    expect(swept).toBe(1);

    const session = await db('sessions').where({ id: 'sweep-remote-1' }).first();
    expect(session.status).toBe(SessionStatus.EXPIRED);
    expect(session.error_message).toBe('swept');

    const usage = await db('remote_browser_usage').where({ session_id: 'sweep-remote-1' }).first();
    expect(usage.end_reason).toBe('swept');
    expect(usage.ended_at).toBeTruthy();

    const local = await db('sessions').where({ id: 'sweep-local-1' }).first();
    expect(local.status).toBe(SessionStatus.CONNECTED);

    // 再跑一遍：已经终态的不再是候选
    expect(await sweepStaleRemoteSessions({ now: NOW })).toBe(0);
  });

  it('评审 3：心跳列表未知（管理端刚重启、还没收到这台机器的心跳）→ 跳过不结算', async () => {
    const { userId } = await seedFixtures();
    const stale = new Date(NOW.getTime() - 2 * 3600 * 1000);
    await seedRemoteSession('sweep-unknown-list', userId, stale);

    // 不调用 noteHeartbeatSessionList：getLastActiveSessionIds 返回 undefined

    const swept = await sweepStaleRemoteSessions({ now: NOW });
    expect(swept).toBe(0);
    const session = await db('sessions').where({ id: 'sweep-unknown-list' }).first();
    expect(session.status).toBe(SessionStatus.CONNECTED);
    expect(session.end_time).toBeNull();
    const usage = await db('remote_browser_usage').where({ session_id: 'sweep-unknown-list' }).first();
    expect(usage.end_reason).toBeNull();
  });

  it('机器心跳的活跃会话列表里还有它的会话不动；新的会话（60 分钟内）不动', async () => {
    const { userId } = await seedFixtures();
    const stale = new Date(NOW.getTime() - 2 * 3600 * 1000);
    await seedRemoteSession('sweep-alive', userId, stale);
    await seedRemoteSession('sweep-fresh', userId, new Date(NOW.getTime() - 5 * 60 * 1000));

    noteHeartbeatSessionList('gw-sweep', ['sweep-alive']);

    const swept = await sweepStaleRemoteSessions({ now: NOW });
    // 只有 fresh 不在候选（开始时间不足 60 分钟）；alive 在心跳列表里也不动
    expect(swept).toBe(0);
    expect((await db('sessions').where({ id: 'sweep-alive' }).first()).status).toBe(SessionStatus.CONNECTED);
    expect((await db('sessions').where({ id: 'sweep-fresh' }).first()).status).toBe(SessionStatus.CONNECTED);
  });

  it('已终态 / 已有 end_time 的会话不是候选', async () => {
    const { userId } = await seedFixtures();
    const stale = new Date(NOW.getTime() - 2 * 3600 * 1000);
    await seedRemoteSession('sweep-done', userId, stale);
    await db('sessions').where({ id: 'sweep-done' }).update({
      status: SessionStatus.DISCONNECTED,
      end_time: NOW,
    });

    expect(await sweepStaleRemoteSessions({ now: NOW })).toBe(0);
  });
});
