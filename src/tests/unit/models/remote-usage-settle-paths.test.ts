/**
 * 终态结算路径 → 流水结束原因映射的 DB 级单测（PR-2b）
 *
 * 覆盖设计 §10「PR-2b」第 1 条的四条结束路径 + 评审补充的三条：
 * - 空闲回收（markExpired + reason=idle_timeout）→ idle_timeout
 * - 其它回收原因（resource_pressure / connect_timeout）→ 统一 expired
 * - 机器离线（handleMachineOfflineSessions → markDisconnected + status: ERROR）→ machine_offline
 * - 普通断开（markDisconnected）→ disconnected
 * - 机器上报 closed + reason（远端 CDP 连接断开）→ reason 照抄
 * - 断开后确认被回收（markReclaimedAfterDisconnect）→ end_reason 跟着改成回收原因
 * - 从未接入（created）就收到 closed + remote_disconnected → reason 照抄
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

async function seedCloudSession(
  sessionId: string,
  userId: number,
  machineId: string,
  status: SessionStatus = SessionStatus.CONNECTED
): Promise<void> {
  await db('sessions').insert({
    id: sessionId,
    user_id: userId,
    machine_id: machineId,
    status,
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

/** 机器端会话状态上报的真实处理路径（ConnectionMessageHandler） */
async function reportStatus(
  machineId: string,
  sessionId: string,
  status: string,
  extra: Record<string, unknown> = {}
): Promise<void> {
  const { ConnectionMessageHandler } = await import('../../../services/machine-grpc/connection-message-handler.js');
  const handler = new ConnectionMessageHandler({ sendCloseBrowserCommand: vi.fn() } as never);
  await handler.handle(machineId, {
    session_status: { session_id: sessionId, status, duration: 0, ...extra },
  } as never);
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

  it('评审 1-i：connected 时收到 closed + reason=remote_disconnected → 流水 end_reason 照抄 reason', async () => {
    await seedCloudSession('path-closed-reason', userId, machineId);
    await reportStatus(machineId, 'path-closed-reason', 'closed', { reason: 'remote_disconnected' });

    const session = await db('sessions').where({ id: 'path-closed-reason' }).first();
    expect(session.status).toBe(SessionStatus.DISCONNECTED);
    expect(await endReasonOf('path-closed-reason')).toBe('remote_disconnected');
  });

  it('评审 1-ii：断开后确认被回收 → 流水 end_reason 改成回收原因，时长和钱不动，重复上报不再改', async () => {
    await seedCloudSession('path-reclaimed', userId, machineId);
    const settled = await SessionModel.markDisconnected('path-reclaimed', 0);
    expect(settled?.status).toBe(SessionStatus.DISCONNECTED);
    expect(await endReasonOf('path-reclaimed')).toBe('disconnected');
    const before = await db('remote_browser_usage').where({ session_id: 'path-reclaimed' }).first();

    const reclaimed = await SessionModel.markReclaimedAfterDisconnect('path-reclaimed', 'idle_timeout');
    expect(reclaimed?.status).toBe(SessionStatus.EXPIRED);

    const after = await db('remote_browser_usage').where({ session_id: 'path-reclaimed' }).first();
    expect(after.end_reason).toBe('idle_timeout');
    // 只改原因：时长 / 计费 / 费用保持断开结算时的值
    expect(Number(after.duration_seconds)).toBe(Number(before.duration_seconds));
    expect(Number(after.billable_seconds)).toBe(Number(before.billable_seconds));
    expect(Number(after.charged_cost)).toBe(Number(before.charged_cost));
    expect(new Date(after.ended_at).toISOString()).toBe(new Date(before.ended_at).toISOString());

    // 重复上报：会话行已不是 disconnected → 返回 null，流水不再被改
    const again = await SessionModel.markReclaimedAfterDisconnect('path-reclaimed', 'idle_timeout');
    expect(again).toBeNull();
    expect(await endReasonOf('path-reclaimed')).toBe('idle_timeout');
  });

  it('评审 1-iii：从未接入（created）就收到 closed + remote_disconnected → 流水 end_reason 照抄', async () => {
    await seedCloudSession('path-created-reason', userId, machineId, SessionStatus.CREATED);
    await reportStatus(machineId, 'path-created-reason', 'closed', { reason: 'remote_disconnected' });

    const session = await db('sessions').where({ id: 'path-created-reason' }).first();
    expect(session.status).toBe(SessionStatus.EXPIRED);
    expect(await endReasonOf('path-created-reason')).toBe('remote_disconnected');
  });
});
