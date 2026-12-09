/**
 * 会话亲和推断服务用例（PR feat/session-affinity）
 *
 * - needsLoginStateAffinity：哪些会话需要亲和（sharedUserData / storageStatePath）
 * - findLoginStateHomeMachineId：从 sessions 表推断「该用户的登录态在哪台机器」
 *   - 修订（2026-12-09）：该用户此刻有活跃共享会话（created/connected 且 sharedUserData:true）时，
 *     共享会话请求不做亲和（避免把「再建一个共享会话」变成确定撞 SHARED_SESSION_EXISTS）
 *   - 共享目录 / storageStatePath 文件不随会话结束删除，所以终态行依然是有效线索
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { clearAllTables } from '../../helpers/database.js';
import { SessionStatus } from '@shared/types/index.js';
import { needsLoginStateAffinity, findLoginStateHomeMachineId } from '../../../services/session-affinity.service.js';

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

let sessionSeq = 0;

async function seedUser(id: number): Promise<void> {
  await db('users').insert({
    id,
    username: `affinity-user-${id}`,
    password: 'not-a-real-password',
    credits: 100,
    created_at: new Date(),
    updated_at: new Date(),
  });
}

async function seedSession(input: {
  userId: number;
  machineId: string | null;
  status: SessionStatus;
  options: unknown;
  createdAt: Date;
}): Promise<void> {
  sessionSeq += 1;
  await db('sessions').insert({
    id: `affinity-sess-${sessionSeq}`,
    user_id: input.userId,
    machine_id: input.machineId,
    status: input.status,
    options: typeof input.options === 'string' ? input.options : JSON.stringify(input.options),
    created_at: input.createdAt,
    updated_at: input.createdAt,
  });
}

const minutesAgo = (minutes: number): Date => new Date(Date.now() - minutes * 60 * 1000);

describe('needsLoginStateAffinity 判定', () => {
  it('sharedUserData:true 与 storageStatePath 需要亲和', () => {
    expect(needsLoginStateAffinity({ sharedUserData: true })).toBe(true);
    expect(needsLoginStateAffinity({ storageStatePath: '/tmp/fake-state.json' })).toBe(true);
  });

  it('内联 storageState / cookies / localStorage / 空选项不需要亲和（登录态随请求注入，与机器无关）', () => {
    expect(needsLoginStateAffinity({ storageState: { cookies: [], origins: [] } })).toBe(false);
    expect(needsLoginStateAffinity({ cookies: { fake: 'v' } })).toBe(false);
    expect(needsLoginStateAffinity({ localStorage: { fake: 'v' } })).toBe(false);
    expect(needsLoginStateAffinity({})).toBe(false);
    expect(needsLoginStateAffinity(undefined)).toBe(false);
    expect(needsLoginStateAffinity({ sharedUserData: false })).toBe(false);
  });
});

describe('findLoginStateHomeMachineId 推断', () => {
  beforeAll(async () => {
    await initDatabase();
  });

  beforeEach(async () => {
    await clearAllTables();
  });

  it('修订规则：用户此刻有活跃共享会话（created）→ 共享请求不做亲和，返回 null', async () => {
    await seedUser(1);
    await seedSession({
      userId: 1,
      machineId: 'aff-machine-active',
      status: SessionStatus.CREATED,
      options: { sharedUserData: true },
      createdAt: minutesAgo(1),
    });
    await seedSession({
      userId: 1,
      machineId: 'aff-machine-old',
      status: SessionStatus.DISCONNECTED,
      options: { sharedUserData: true },
      createdAt: minutesAgo(30),
    });

    const machineId = await findLoginStateHomeMachineId(1, { sharedUserData: true });

    expect(machineId).toBeNull();
  });

  it('修订规则：活跃共享会话是 connected 状态时同样返回 null', async () => {
    await seedUser(2);
    await seedSession({
      userId: 2,
      machineId: 'aff-machine-active',
      status: SessionStatus.CONNECTED,
      options: { sharedUserData: true },
      createdAt: minutesAgo(2),
    });

    expect(await findLoginStateHomeMachineId(2, { sharedUserData: true })).toBeNull();
  });

  it('修订规则：活跃会话里只有非共享会话 → 不算活跃共享，正常亲和到最近的共享行', async () => {
    await seedUser(3);
    await seedSession({
      userId: 3,
      machineId: null,
      status: SessionStatus.CONNECTED,
      options: { userAgent: 'plain-session' },
      createdAt: minutesAgo(1),
    });
    await seedSession({
      userId: 3,
      machineId: 'aff-machine-home',
      status: SessionStatus.DISCONNECTED,
      options: { sharedUserData: true },
      createdAt: minutesAgo(40),
    });

    expect(await findLoginStateHomeMachineId(3, { sharedUserData: true })).toBe('aff-machine-home');
  });

  it('共享目录不随会话结束删除：最近的终态共享行就是目标机器（平局按 created_at 取最新）', async () => {
    await seedUser(4);
    await seedSession({
      userId: 4,
      machineId: 'aff-machine-older',
      status: SessionStatus.DISCONNECTED,
      options: { sharedUserData: true },
      createdAt: minutesAgo(50),
    });
    await seedSession({
      userId: 4,
      machineId: 'aff-machine-newer',
      status: SessionStatus.ERROR,
      options: { sharedUserData: true },
      createdAt: minutesAgo(10),
    });

    expect(await findLoginStateHomeMachineId(4, { sharedUserData: true })).toBe('aff-machine-newer');
  });

  it('历史行混着内联 storageState / 坏 JSON / options 为 null 的行：全部跳过不抛错', async () => {
    await seedUser(5);
    await seedSession({
      userId: 5,
      machineId: 'aff-machine-noise',
      status: SessionStatus.DISCONNECTED,
      options: { storageState: { cookies: [], origins: [] } },
      createdAt: minutesAgo(5),
    });
    await seedSession({
      userId: 5,
      machineId: 'aff-machine-broken',
      status: SessionStatus.DISCONNECTED,
      options: '{not-valid-json',
      createdAt: minutesAgo(6),
    });
    await seedSession({
      userId: 5,
      machineId: 'aff-machine-null-options',
      status: SessionStatus.DISCONNECTED,
      options: null,
      createdAt: minutesAgo(7),
    });
    await seedSession({
      userId: 5,
      machineId: 'aff-machine-home',
      status: SessionStatus.COMPLETED,
      options: { sharedUserData: true },
      createdAt: minutesAgo(60),
    });

    expect(await findLoginStateHomeMachineId(5, { sharedUserData: true })).toBe('aff-machine-home');
  });

  it('没有任何可推断的行（无会话 / machine_id 全空 / 全是非共享行）→ null', async () => {
    await seedUser(6);
    await seedSession({
      userId: 6,
      machineId: null,
      status: SessionStatus.DISCONNECTED,
      options: { sharedUserData: true },
      createdAt: minutesAgo(3),
    });
    await seedSession({
      userId: 6,
      machineId: 'aff-machine-plain',
      status: SessionStatus.DISCONNECTED,
      options: { userAgent: 'plain' },
      createdAt: minutesAgo(4),
    });

    expect(await findLoginStateHomeMachineId(6, { sharedUserData: true })).toBeNull();
    expect(await findLoginStateHomeMachineId(7, { sharedUserData: true })).toBeNull();
  });

  it('storageStatePath 请求：按「同一路径最近一次使用」推断，路径不同 / 其他行不算', async () => {
    await seedUser(8);
    await seedSession({
      userId: 8,
      machineId: 'aff-machine-other-path',
      status: SessionStatus.DISCONNECTED,
      options: { storageStatePath: '/tmp/some-other-state.json' },
      createdAt: minutesAgo(1),
    });
    await seedSession({
      userId: 8,
      machineId: 'aff-machine-path-home',
      status: SessionStatus.COMPLETED,
      options: { storageStatePath: '/tmp/fake-state.json' },
      createdAt: minutesAgo(30),
    });

    expect(await findLoginStateHomeMachineId(8, { storageStatePath: '/tmp/fake-state.json' })).toBe(
      'aff-machine-path-home'
    );
    expect(await findLoginStateHomeMachineId(8, { storageStatePath: '/tmp/never-used.json' })).toBeNull();
  });

  it('storageStatePath 请求不受「活跃共享会话」修订影响（没有单例限制）', async () => {
    await seedUser(9);
    await seedSession({
      userId: 9,
      machineId: 'aff-machine-shared-active',
      status: SessionStatus.CONNECTED,
      options: { sharedUserData: true },
      createdAt: minutesAgo(1),
    });
    await seedSession({
      userId: 9,
      machineId: 'aff-machine-path-home',
      status: SessionStatus.COMPLETED,
      options: { storageStatePath: '/tmp/fake-state.json' },
      createdAt: minutesAgo(30),
    });

    expect(await findLoginStateHomeMachineId(9, { storageStatePath: '/tmp/fake-state.json' })).toBe(
      'aff-machine-path-home'
    );
  });

  it('AFF-Q8: 混用用户——匹配行前面有 30 条不匹配的新行，仍能推断到（SQL 先按字段名粗筛）', async () => {
    await seedUser(10);
    // 30 条更新的非匹配行：其中 3 条带 sharedUserData:false（LIKE 命中键名、逐行判断时被
    // 精确条件排除），其余是普通会话。旧实现只看「最近 20 条」，匹配行早被挤出窗口，
    // 混用用户的亲和静默失效
    for (let i = 0; i < 30; i++) {
      const options = i % 10 === 0 ? { sharedUserData: false } : { userAgent: `plain-${i}` };
      await seedSession({
        userId: 10,
        machineId: `aff-machine-plain-${i}`,
        status: SessionStatus.DISCONNECTED,
        options,
        createdAt: minutesAgo(60 + i),
      });
    }
    await seedSession({
      userId: 10,
      machineId: 'aff-machine-home',
      status: SessionStatus.DISCONNECTED,
      options: { sharedUserData: true },
      createdAt: minutesAgo(90),
    });

    expect(await findLoginStateHomeMachineId(10, { sharedUserData: true })).toBe('aff-machine-home');
  });

  it('历史行 options 存成空串 / 字符串 null：安全跳过不抛错（空串不是 NULL，whereNotNull 查得出来）', async () => {
    // MySQL 的 JSON 列插不进空串（非法 JSON），这类行只可能出现在 sqlite / 历史 TEXT 列；
    // 逐行 parse 对它们返回 null，按无线索跳过
    await seedUser(11);
    await seedSession({
      userId: 11,
      machineId: 'aff-machine-empty-opts',
      status: SessionStatus.DISCONNECTED,
      options: '',
      createdAt: minutesAgo(5),
    });
    await seedSession({
      userId: 11,
      machineId: 'aff-machine-null-opts',
      status: SessionStatus.DISCONNECTED,
      options: 'null',
      createdAt: minutesAgo(6),
    });
    await seedSession({
      userId: 11,
      machineId: 'aff-machine-home',
      status: SessionStatus.DISCONNECTED,
      options: { sharedUserData: true },
      createdAt: minutesAgo(60),
    });

    expect(await findLoginStateHomeMachineId(11, { sharedUserData: true })).toBe('aff-machine-home');
  });
});
