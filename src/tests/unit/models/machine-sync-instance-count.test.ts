/**
 * MachineModel.syncInstanceCount 用例（issue #76）
 * 验证每条心跳按 max(库里活跃会话数, 机器上报数) 校正 machines.instance_count：
 * 虚高调低（CAS）、偏低调高（只升不降）、相等不写、created 行计入、并发不丢更新
 */
import { describe, it, expect, beforeEach, beforeAll, vi } from 'vitest';
import { db, initDatabase } from '../../../config/database.js';
import { MachineModel } from '../../../models/machine.model.js';
import { clearAllTables } from '../../helpers/database.js';

vi.mock('@shared/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

let userId = 0;

async function seedMachine(id: string, instanceCount: number): Promise<void> {
  await MachineModel.register({
    id,
    hostname: `host-${id}`,
    ip: '127.0.0.1',
    instanceCount,
    maxInstances: 10,
  });
  await db('machines').where({ id }).update({ instance_count: instanceCount });
}

async function seedSession(id: string, machineId: string, status: string): Promise<void> {
  await db('sessions').insert({ id, user_id: userId, machine_id: machineId, status });
}

async function getInstanceCount(id: string): Promise<number> {
  const row = await db('machines').where({ id }).select('instance_count').first();
  return Number(row.instance_count);
}

describe('MachineModel.syncInstanceCount', () => {
  beforeAll(async () => {
    await initDatabase();
    await db('users').insert({ username: 'sync-user', password: 'x', email: 'sync-user@example.com' });
    userId = (await db('users').where({ username: 'sync-user' }).first()).id;
  });

  beforeEach(async () => {
    await clearAllTables();
    vi.clearAllMocks();
    await db('users').insert({ id: userId, username: 'sync-user', password: 'x', email: 'sync-user@example.com' });
    await seedMachine('machine-001', 0);
  });

  it('虚高：库里没有活跃会话、机器上报 0 → 调低', async () => {
    await seedMachine('machine-001', 3);

    const changed = await MachineModel.syncInstanceCount('machine-001', 0);

    expect(changed).toBe(true);
    expect(await getInstanceCount('machine-001')).toBe(0);
  });

  it('偏低：机器上报 5、库里只有 2 条活跃会话 → 调高到 5', async () => {
    await seedMachine('machine-001', 1);
    await seedSession('s1', 'machine-001', 'connected');
    await seedSession('s2', 'machine-001', 'created');

    const changed = await MachineModel.syncInstanceCount('machine-001', 5);

    expect(changed).toBe(true);
    expect(await getInstanceCount('machine-001')).toBe(5);
  });

  it('reported > dbActive 时取 reported（库里已结算但浏览器还活着）', async () => {
    await seedMachine('machine-001', 0);
    await seedSession('s1', 'machine-001', 'connected');
    await seedSession('s2', 'machine-001', 'disconnected');

    await MachineModel.syncInstanceCount('machine-001', 3);

    expect(await getInstanceCount('machine-001')).toBe(3);
  });

  it('created 行计入：启动中的会话不被漏掉', async () => {
    await seedSession('s1', 'machine-001', 'created');
    await seedSession('s2', 'machine-001', 'created');
    await seedSession('s3', 'machine-001', 'connected');
    await seedSession('s4', 'machine-001', 'disconnected');
    await seedSession('s5', 'machine-001', 'error');
    await seedSession('s6', 'machine-001', 'expired');

    // 机器上报 0（浏览器还没起来），但 3 条启动中 / 已连接的行必须算进去
    await MachineModel.syncInstanceCount('machine-001', 0);

    expect(await getInstanceCount('machine-001')).toBe(3);
  });

  it('相等时不写', async () => {
    await seedMachine('machine-001', 2);
    await seedSession('s1', 'machine-001', 'connected');
    await seedSession('s2', 'machine-001', 'created');
    const updateSpy = vi.spyOn(db, 'update');

    const changed = await MachineModel.syncInstanceCount('machine-001', 2);

    expect(changed).toBe(false);
    expect(updateSpy).not.toHaveBeenCalled();
    expect(await getInstanceCount('machine-001')).toBe(2);
    updateSpy.mockRestore();
  });

  it('往下调用 CAS：读到的值在写入前被并发改大 → 不覆盖', async () => {
    await seedMachine('machine-001', 3);
    // 函数读完当前值(3)的那条 SELECT 一返回，就模拟创建路径把计数 +1 到 4（此时函数还没走到写入）
    let hooked = false;
    // knex 的 query-response 事件参数顺序是 (response, queryData, context)
    const bumpAfterRead = (_response: unknown, query: { sql?: string }): void => {
      const sql = query.sql ?? '';
      if (!hooked && /^select/i.test(sql.trim()) && sql.includes('instance_count')) {
        hooked = true;
        // 不 await：模拟另一条并发路径；接上 then 是为了让这次写入真的执行并吞掉可能的拒绝
        db('machines')
          .where({ id: 'machine-001' })
          .update({ instance_count: 4 })
          .then(
            () => undefined,
            () => undefined
          );
      }
    };
    db.on('query-response', bumpAfterRead);

    let changed: boolean;
    try {
      changed = await MachineModel.syncInstanceCount('machine-001', 0);
    } finally {
      db.removeListener('query-response', bumpAfterRead);
    }

    expect(hooked).toBe(true);
    expect(changed).toBe(false);
    // 并发写入的 4 被保留，没有被这次心跳的 0 覆盖；期间库内活跃会话也是 0
    expect(await getInstanceCount('machine-001')).toBe(4);
  });

  it('reported 非有限数或负数按 0 处理', async () => {
    await seedMachine('machine-001', 2);
    await seedSession('s1', 'machine-001', 'connected');

    await MachineModel.syncInstanceCount('machine-001', Number.NaN);
    expect(await getInstanceCount('machine-001')).toBe(1);

    await seedMachine('machine-001', 2);
    await MachineModel.syncInstanceCount('machine-001', -4);
    expect(await getInstanceCount('machine-001')).toBe(1);
  });

  it('机器不存在时不写、不抛', async () => {
    const updateSpy = vi.spyOn(db, 'update');

    await expect(MachineModel.syncInstanceCount('ghost', 3)).resolves.toBe(false);
    expect(updateSpy).not.toHaveBeenCalled();
    updateSpy.mockRestore();
  });
});
