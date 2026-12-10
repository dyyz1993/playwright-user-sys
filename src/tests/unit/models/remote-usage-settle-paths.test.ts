/**
 * 终态结算路径 → 流水结束原因映射的 DB 级单测（PR-2b）
 *
 * 覆盖设计 §10「PR-2b」第 1 条的四条结束路径：
 * - 空闲回收（markExpired + reason=idle_timeout）→ idle_timeout
 * - 其它回收原因（resource_pressure / connect_timeout）→ 统一 expired
 * - 机器离线（handleMachineOfflineSessions → markDisconnected + status: ERROR）→ machine_offline
 * - 普通断开（markDisconnected）→ disconnected
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { SessionModel } from '../../../models/session/index.js';
import { UserModel } from '../../../models/user.model.js';
import { MachineModel } from '../../../models/machine.model.js';
import { RemoteUsageModel } from '../../../models/remote/remote-usage.model.js';
import { hashPassword } from '../../../utils/auth.js';
import { UserRole, UserStatus, SessionStatus } from '../../../shared/types/index.js';
import { clearAllTables } from '../../helpers/database.js';
import { handleMachineOfflineSessions, resetOfflineGraceForTests } from '../../../services/machine-offline.service.js';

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

async function seedCloudSession(sessionId: string, userId: number, machineId: string): Promise<void> {
  await db('sessions').insert({
    id: sessionId,
    user_id: userId,
    machine_id: machineId,
    status: SessionStatus.CONNECTED,
    options: '{}',
    backend_type: 'remote',
    remote_provider: 'cf-free',
    start_time: new Date(Date.now() - 120 * 1000),
    end_time: null,
    duration: 0,
    credits_used: 1,
    created_at: new Date(Date.now() - 120 * 1000),
    updated_at: new Date(),
  });
  await RemoteUsageModel.openForSession({
    sessionId,
    userId,
    machineId,
    remoteProviders: [{ name: 'cf-free', kind: 'cloudflare', maxConcurrent: 3 }],
    schedulingTier: 'fallback',
    providerName: 'cf-free',
    providerSessionId: `provider-${sessionId.slice(0, 8)}`,
    remoteStartedAtMs: String(Date.now() - 120 * 1000),
    cloudRequested: false,
  });
}

async function endReasonOf(sessionId: string): Promise<string | null> {
  const row = await db('remote_browser_usage').where({ session_id: sessionId }).first();
  return row?.end_reason ?? null;
}

describe('终态结算路径的流水结束原因', () => {
  let userId: number;
  let machineId: string;

  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();
    resetOfflineGraceForTests(Date.now());

    const user = await UserModel.create({
      username: `usage_paths_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      password: await hashPassword('password123'),
      role: UserRole.USER,
      status: UserStatus.ACTIVE,
      credits: 100,
    });
    if (!user) throw new Error('failed to create user');
    userId = user.id;

    machineId = `gw-${Math.random().toString(36).slice(2, 8)}`;
    const machine = await MachineModel.register({
      id: machineId,
      hostname: 'gw',
      ip: '127.0.0.1',
      maxInstances: 4,
      instanceCount: 0,
    });
    if (!machine) throw new Error('failed to create machine');
    await db('machines')
      .where({ id: machineId })
      .update({
        backend_type: 'remote',
        scheduling_tier: 'fallback',
        remote_providers: JSON.stringify([{ name: 'cf-free', kind: 'cloudflare', maxConcurrent: 3 }]),
      });
  });

  it('空闲回收：markExpired + reason=idle_timeout → 流水 end_reason=idle_timeout', async () => {
    await seedCloudSession('path-idle', userId, machineId);
    const settled = await SessionModel.markExpired('path-idle', 0, 'idle_timeout');
    expect(settled?.status).toBe(SessionStatus.EXPIRED);
    expect(await endReasonOf('path-idle')).toBe('idle_timeout');
  });

  it('其它过期原因（resource_pressure / connect_timeout）→ 统一 expired', async () => {
    await seedCloudSession('path-pressure', userId, machineId);
    await SessionModel.markExpired('path-pressure', 0, 'resource_pressure');
    expect(await endReasonOf('path-pressure')).toBe('expired');

    await seedCloudSession('path-timeout', userId, machineId);
    await SessionModel.markExpired('path-timeout', 0, 'connect_timeout');
    expect(await endReasonOf('path-timeout')).toBe('expired');
  });

  it('机器离线：handleMachineOfflineSessions → 流水 end_reason=machine_offline，只结一次', async () => {
    await seedCloudSession('path-offline', userId, machineId);
    const settledCount = await handleMachineOfflineSessions(machineId, '机器离线：连接断开', { force: true });
    expect(settledCount).toBe(1);
    expect(await endReasonOf('path-offline')).toBe('machine_offline');

    // 再跑一遍：会话已终态，流水不变（幂等）
    await handleMachineOfflineSessions(machineId, '机器离线：连接断开', { force: true });
    expect(await endReasonOf('path-offline')).toBe('machine_offline');
    const rows = await db('remote_browser_usage').where({ session_id: 'path-offline' });
    expect(rows).toHaveLength(1);
  });

  it('普通断开：markDisconnected → 流水 end_reason=disconnected', async () => {
    await seedCloudSession('path-disconnect', userId, machineId);
    const settled = await SessionModel.markDisconnected('path-disconnect', 0);
    expect(settled?.status).toBe(SessionStatus.DISCONNECTED);
    expect(await endReasonOf('path-disconnect')).toBe('disconnected');
  });
});
