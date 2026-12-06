/**
 * issue #107：心跳里的会话最后活动时间落库到 sessions.last_activity
 * 用真实 SQLite：要验证的是「哪些会话写、哪些不写」和事务 / 终态条件，mock 掉库测不出来
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { SessionModel } from '../../../models/session/index.js';
import { UserModel } from '../../../models/user.model.js';
import { MachineModel } from '../../../models/machine.model.js';
import { hashPassword } from '../../../utils/auth.js';
import { UserRole, UserStatus, SessionStatus } from '../../../shared/types/index.js';
import { clearAllTables } from '../../helpers/database.js';
import {
  syncSessionLastActivity,
  pairSessionLastActivity,
  LAST_ACTIVITY_MIN_CHANGE_MS,
} from '../../../services/session-activity.service.js';

vi.mock('../../../utils/webhook.js', () => ({
  createWebhookEvent: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const NOW = new Date('2026-12-06T00:00:00.000Z').getTime();
const MACHINE_ID = 'machine-activity-1';

let userId: number;

async function seedSession(id: string, status: SessionStatus, lastActivityMs: number | null): Promise<void> {
  await db('sessions').insert({
    id,
    user_id: userId,
    machine_id: MACHINE_ID,
    status,
    start_time: new Date(NOW - 3_600_000),
    last_activity: lastActivityMs === null ? null : new Date(lastActivityMs),
  });
}

async function storedLastActivity(id: string): Promise<number | null> {
  const row = await db('sessions').where({ id }).select('last_activity').first();
  return row?.last_activity ? new Date(row.last_activity).getTime() : null;
}

describe('pairSessionLastActivity', () => {
  it('LA-01: 按下标配对，0 和非法值跳过', () => {
    expect(
      pairSessionLastActivity({
        timestamp: NOW,
        cpu_usage: 0,
        memory_usage: 0,
        active_sessions: 3,
        active_session_ids: ['a', 'b', 'c'],
        session_last_activity_ms: [100, 0, 300],
      })
    ).toEqual([
      { sessionId: 'a', lastActivityMs: 100 },
      { sessionId: 'c', lastActivityMs: 300 },
    ]);
  });

  it('LA-02: 旧机器端（没有字段）/ 没有会话列表 → 空数组', () => {
    expect(pairSessionLastActivity({ timestamp: NOW, cpu_usage: 0, memory_usage: 0, active_sessions: 1 })).toEqual([]);
    expect(
      pairSessionLastActivity({
        timestamp: NOW,
        cpu_usage: 0,
        memory_usage: 0,
        active_sessions: 1,
        active_session_ids: ['a'],
      })
    ).toEqual([]);
  });

  it('LA-03: 两个数组长度不一致时只配对前缀', () => {
    expect(
      pairSessionLastActivity({
        timestamp: NOW,
        cpu_usage: 0,
        memory_usage: 0,
        active_sessions: 3,
        active_session_ids: ['a', 'b', 'c'],
        session_last_activity_ms: [100, 200],
      })
    ).toEqual([
      { sessionId: 'a', lastActivityMs: 100 },
      { sessionId: 'b', lastActivityMs: 200 },
    ]);
  });
});

describe('syncSessionLastActivity', () => {
  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    await clearAllTables();
    const user = await UserModel.create({
      username: `activity_${Date.now()}_${Math.random().toString(36).slice(2)}`,
      password: await hashPassword('password123'),
      role: UserRole.USER,
      status: UserStatus.ACTIVE,
      credits: 100,
    });
    if (!user) throw new Error('创建测试用户失败');
    userId = user.id;
    await MachineModel.register({
      id: MACHINE_ID,
      hostname: 'host-activity',
      ip: '127.0.0.1',
      instanceCount: 0,
      maxInstances: 10,
    });
  });

  function heartbeat(ids: string[], activity: number[]) {
    return {
      timestamp: Date.now(),
      cpu_usage: 10,
      memory_usage: 20,
      active_sessions: ids.length,
      active_session_ids: ids,
      session_last_activity_ms: activity,
    };
  }

  it('LA-04: 库里是 NULL（生产现状）→ 写入', async () => {
    await seedSession('s-null', SessionStatus.CONNECTED, null);

    const touched = await syncSessionLastActivity(MACHINE_ID, heartbeat(['s-null'], [NOW - 5_000]));

    expect(touched).toBe(1);
    expect(await storedLastActivity('s-null')).toBe(NOW - 5_000);
  });

  it('LA-05: 距现值变化不足 30 秒 → 不写（也不开事务）', async () => {
    await seedSession('s-recent', SessionStatus.CONNECTED, NOW - 100_000);

    const touched = await syncSessionLastActivity(
      MACHINE_ID,
      heartbeat(['s-recent'], [NOW - 100_000 + (LAST_ACTIVITY_MIN_CHANGE_MS - 1)])
    );

    expect(touched).toBe(0);
    expect(await storedLastActivity('s-recent')).toBe(NOW - 100_000);
  });

  it('LA-06: 变化正好 30 秒 → 写', async () => {
    await seedSession('s-edge', SessionStatus.CONNECTED, NOW - 100_000);

    const touched = await syncSessionLastActivity(
      MACHINE_ID,
      heartbeat(['s-edge'], [NOW - 100_000 + LAST_ACTIVITY_MIN_CHANGE_MS])
    );

    expect(touched).toBe(1);
    expect(await storedLastActivity('s-edge')).toBe(NOW - 100_000 + LAST_ACTIVITY_MIN_CHANGE_MS);
  });

  it('LA-07: 终态会话（任意一种）不写', async () => {
    // completed 在枚举里但库表的 enum 列不允许，实际存不进去，这里只测库允许的三种终态
    const terminal = [SessionStatus.DISCONNECTED, SessionStatus.ERROR, SessionStatus.EXPIRED];
    for (const status of terminal) {
      await seedSession(`s-${status}`, status, null);
    }

    const touched = await syncSessionLastActivity(
      MACHINE_ID,
      heartbeat(
        terminal.map((status) => `s-${status}`),
        terminal.map(() => NOW - 5_000)
      )
    );

    expect(touched).toBe(0);
    for (const status of terminal) {
      expect(await storedLastActivity(`s-${status}`)).toBeNull();
    }
  });

  it('LA-08: 一个心跳里多个会话：该写的批量写（一次事务），不该写的不动', async () => {
    await seedSession('s-write-1', SessionStatus.CREATED, null);
    await seedSession('s-write-2', SessionStatus.CONNECTED, NOW - 600_000);
    await seedSession('s-skip', SessionStatus.CONNECTED, NOW - 10_000);
    await seedSession('s-terminal', SessionStatus.DISCONNECTED, null);

    const touched = await syncSessionLastActivity(
      MACHINE_ID,
      heartbeat(['s-write-1', 's-write-2', 's-skip', 's-terminal'], [NOW - 1_000, NOW - 2_000, NOW - 12_000, NOW])
    );

    expect(touched).toBe(2);
    expect(await storedLastActivity('s-write-1')).toBe(NOW - 1_000);
    expect(await storedLastActivity('s-write-2')).toBe(NOW - 2_000);
    expect(await storedLastActivity('s-skip')).toBe(NOW - 10_000);
    expect(await storedLastActivity('s-terminal')).toBeNull();
  });

  it('LA-09: 旧机器端（没有这个字段）不报错、不写', async () => {
    await seedSession('s-old', SessionStatus.CONNECTED, null);

    const touched = await syncSessionLastActivity(MACHINE_ID, {
      timestamp: Date.now(),
      cpu_usage: 10,
      memory_usage: 20,
      active_sessions: 1,
      active_session_ids: ['s-old'],
    });

    expect(touched).toBe(0);
    expect(await storedLastActivity('s-old')).toBeNull();
    const { logger } = await import('@shared/utils/logger.js');
    expect(logger.error).not.toHaveBeenCalled();
  });

  it('LA-10: 还没有客户端接入过的会话（时间戳 0）不写', async () => {
    await seedSession('s-fresh', SessionStatus.CREATED, null);

    const touched = await syncSessionLastActivity(MACHINE_ID, heartbeat(['s-fresh'], [0]));

    expect(touched).toBe(0);
    expect(await storedLastActivity('s-fresh')).toBeNull();
  });

  it('LA-11: 库里已经不存在的会话 id 被忽略', async () => {
    const touched = await syncSessionLastActivity(MACHINE_ID, heartbeat(['ghost'], [NOW]));

    expect(touched).toBe(0);
  });

  it('LA-12: touchLastActivity 带「非终态」条件：写入前刚被结算的会话不会被改', async () => {
    await seedSession('s-race', SessionStatus.CONNECTED, null);
    const rows = await SessionModel.findLastActivityByIds(['s-race']);
    expect(rows).toHaveLength(1);
    expect(rows[0].status).toBe(SessionStatus.CONNECTED);

    // select 之后、写入之前会话被结算了
    await db('sessions').where({ id: 's-race' }).update({ status: SessionStatus.EXPIRED });

    const touched = await SessionModel.touchLastActivity([{ id: 's-race', last_activity: new Date(NOW) }]);

    expect(touched).toBe(0);
    expect(await storedLastActivity('s-race')).toBeNull();
  });

  it('LA-13: 落库出错只记日志、不抛（不能让心跳处理失败）', async () => {
    await seedSession('s-db-error', SessionStatus.CONNECTED, null);
    const { logger } = await import('@shared/utils/logger.js');
    vi.mocked(logger.error).mockClear();
    const writeSpy = vi.spyOn(SessionModel, 'touchLastActivity').mockRejectedValueOnce(new Error('db gone'));

    await expect(syncSessionLastActivity(MACHINE_ID, heartbeat(['s-db-error'], [NOW]))).resolves.toBe(0);
    expect(logger.error).toHaveBeenCalledWith(
      expect.stringContaining('心跳更新会话最后活动时间失败'),
      expect.anything()
    );
    expect(await storedLastActivity('s-db-error')).toBeNull();
    writeSpy.mockRestore();
  });
});
