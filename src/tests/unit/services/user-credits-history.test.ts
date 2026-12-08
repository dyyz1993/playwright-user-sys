import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { db, initDatabase } from '../../../config/database.js';
import { CreditHistoryModel } from '../../../models/credit-history.model.js';
import * as UserService from '../../../services/user.service.js';
import { UserRole } from '../../../shared/types/index.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const PROJECT_ROOT = path.resolve(__dirname, '../../../..');

function parseMetadata(raw: unknown): Record<string, unknown> | null {
  if (!raw) return null;
  if (typeof raw === 'string') return JSON.parse(raw) as Record<string, unknown>;
  return raw as Record<string, unknown>;
}

/**
 * B-02 充值写积分流水与事务/子事务回滚（真实 SQLite 数据库）：
 * - 单条充值 addCredits：先插流水、再加余额，同事务；流水写失败时余额不变
 * - 批量充值 batchRecharge：每用户独立子事务（savepoint）；某用户流水写失败时两步回滚并计入 failed，
 *   成功用户有流水，同一用户不同时出现在 recharged 和 failed
 * - 建用户带初始积分 createUser：同事务写流水；路由文件 user.routes.ts 里没有写流水的代码
 */
describe('UserService 充值写积分流水与事务回滚（真实 SQLite）', () => {
  const TS = Date.now();
  const createdUserIds: number[] = [];
  let adminId: number;

  beforeAll(async () => {
    await initDatabase();
    const admin = await UserService.createUser({
      username: `b02_ch_admin_${TS}`,
      password: 'Password123',
      role: UserRole.ADMIN,
      credits: 0,
    });
    adminId = admin.id;
    createdUserIds.push(adminId);
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  afterAll(async () => {
    if (createdUserIds.length > 0) {
      await db('credit_history').whereIn('user_id', createdUserIds).del();
      await db('operation_logs').whereIn('target_user_id', createdUserIds).orWhereIn('admin_id', createdUserIds).del();
      await db('users').whereIn('id', createdUserIds).del();
    }
  });

  it('路径 1：createUser 带初始积分在同事务写 recharge 流水；credits=0 不写流水；路由文件无写流水代码', async () => {
    const userWithCredits = await UserService.createUser(
      {
        username: `b02_ch_init_${TS}`,
        password: 'Password123',
        credits: 88,
      },
      adminId
    );
    createdUserIds.push(userWithCredits.id);

    const rows = await db('credit_history').where({ user_id: userWithCredits.id });
    expect(rows).toHaveLength(1);
    expect(rows[0].action).toBe('recharge');
    expect(rows[0].amount).toBe(88);
    expect(rows[0].balance_after).toBe(88);
    expect(rows[0].description).toBe('创建用户时的初始积分');
    expect(parseMetadata(rows[0].metadata)).toEqual({
      type: 'initial_credits',
      admin_id: adminId,
    });

    // credits=0 不应写流水
    const userZero = await UserService.createUser(
      {
        username: `b02_ch_zero_${TS}`,
        password: 'Password123',
        credits: 0,
      },
      adminId
    );
    createdUserIds.push(userZero.id);
    const zeroRows = await db('credit_history').where({ user_id: userZero.id });
    expect(zeroRows).toHaveLength(0);

    // 流水写入失败时，同事务回滚，用户记录不会被创建
    vi.spyOn(CreditHistoryModel, 'create').mockRejectedValueOnce(new Error('模拟建用户流水失败'));
    const rollbackUsername = `b02_ch_init_rb_${TS}`;
    await expect(
      UserService.createUser({ username: rollbackUsername, password: 'Password123', credits: 20 }, adminId)
    ).rejects.toThrow('模拟建用户流水失败');
    const phantom = await db('users').where({ username: rollbackUsername }).first();
    expect(phantom).toBeUndefined();

    // 确认路由文件 user.routes.ts 只透传，不直接写 credit_history / 调 CreditHistoryModel
    const routeSrc = fs.readFileSync(path.join(PROJECT_ROOT, 'src/routes/admin-api/user.routes.ts'), 'utf8');
    expect(routeSrc).not.toContain('credit_history');
    expect(routeSrc).not.toContain('CreditHistoryModel');
  });

  it('路径 2：addCredits 先插流水再加余额（同事务），流水写失败时余额不变（回滚）', async () => {
    const user = await UserService.createUser(
      { username: `b02_ch_single_${TS}`, password: 'Password123', credits: 0 },
      adminId
    );
    createdUserIds.push(user.id);

    // 正常单条充值（带自定义 reason）
    const updated = await UserService.addCredits(user.id, 120, adminId, '活动赠送');
    expect(updated?.credits).toBe(120);

    const rowsAfterFirst = await db('credit_history').where({ user_id: user.id }).orderBy('id', 'asc');
    expect(rowsAfterFirst).toHaveLength(1);
    expect(rowsAfterFirst[0].action).toBe('recharge');
    expect(rowsAfterFirst[0].amount).toBe(120);
    expect(rowsAfterFirst[0].balance_after).toBe(120);
    expect(rowsAfterFirst[0].description).toBe('活动赠送');
    expect(parseMetadata(rowsAfterFirst[0].metadata)).toEqual({
      type: 'recharge',
      admin_id: adminId,
      reason: '活动赠送',
    });

    // 不传 reason 时默认描述为「管理员充值」
    const updated2 = await UserService.addCredits(user.id, 30, adminId);
    expect(updated2?.credits).toBe(150);
    const rowsAfterSecond = await db('credit_history').where({ user_id: user.id }).orderBy('id', 'asc');
    expect(rowsAfterSecond).toHaveLength(2);
    expect(rowsAfterSecond[1].balance_after).toBe(150);
    expect(rowsAfterSecond[1].description).toBe('管理员充值');

    // 验证「先插流水、再加余额」：在 CreditHistoryModel.create 执行瞬间，库里用户余额仍是旧值 150
    const realCreate = CreditHistoryModel.create.bind(CreditHistoryModel);
    let balanceDuringCreate: number | null = null;
    vi.spyOn(CreditHistoryModel, 'create').mockImplementationOnce(async (data, trx) => {
      const runner = trx ?? db;
      const current = await runner('users').where({ id: user.id }).first();
      balanceDuringCreate = Number(current.credits);
      return realCreate(data, trx);
    });
    const updated3 = await UserService.addCredits(user.id, 10, adminId, '顺序检查');
    expect(balanceDuringCreate).toBe(150);
    expect(updated3?.credits).toBe(160);

    // 流水写失败时余额保持 160 不变
    vi.spyOn(CreditHistoryModel, 'create').mockRejectedValueOnce(new Error('模拟单条充值流水失败'));
    await expect(UserService.addCredits(user.id, 50, adminId, '应回滚')).rejects.toThrow('模拟单条充值流水失败');
    const afterFail = await db('users').where({ id: user.id }).first();
    expect(Number(afterFail.credits)).toBe(160);
    const countAfterFail = await db('credit_history').where({ user_id: user.id });
    expect(countAfterFail).toHaveLength(3);
  });

  it('路径 3：batchRecharge 每用户独立子事务；失败用户的两步全部回滚且只出现在 failed，成功用户正常落账与写流水', async () => {
    const u1 = await UserService.createUser({ username: `b02_ch_b1_${TS}`, password: 'Password123', credits: 0 });
    const u2 = await UserService.createUser({ username: `b02_ch_b2_${TS}`, password: 'Password123', credits: 0 });
    const u3 = await UserService.createUser({ username: `b02_ch_b3_${TS}`, password: 'Password123', credits: 0 });
    createdUserIds.push(u1.id, u2.id, u3.id);

    const realCreate = CreditHistoryModel.create.bind(CreditHistoryModel);
    vi.spyOn(CreditHistoryModel, 'create').mockImplementation(async (data, trx) => {
      if (data.user_id === u2.id) {
        throw new Error('模拟 u2 流水写入失败');
      }
      return realCreate(data, trx);
    });

    const result = await UserService.batchRecharge([u1.id, u2.id, u3.id], 75, adminId, '批量发放');

    // u1、u3 成功，u2 失败；u2 绝不同时出现在两个数组
    expect(result.recharged).toEqual([u1.id, u3.id]);
    expect(result.failed).toHaveLength(1);
    expect(result.failed[0].userId).toBe(u2.id);
    expect(result.failed[0].error).toContain('模拟 u2 流水写入失败');
    expect(result.recharged).not.toContain(u2.id);

    // u2 余额不变、无流水
    const u2Row = await db('users').where({ id: u2.id }).first();
    expect(Number(u2Row.credits)).toBe(0);
    const u2History = await db('credit_history').where({ user_id: u2.id });
    expect(u2History).toHaveLength(0);

    // u1 与 u3 余额增加且各自有一条 batch_recharge 流水
    for (const uid of [u1.id, u3.id]) {
      const uRow = await db('users').where({ id: uid }).first();
      expect(Number(uRow.credits)).toBe(75);
      const hist = await db('credit_history').where({ user_id: uid });
      expect(hist).toHaveLength(1);
      expect(hist[0].action).toBe('recharge');
      expect(hist[0].amount).toBe(75);
      expect(hist[0].balance_after).toBe(75);
      expect(hist[0].description).toBe('批量发放');
      expect(parseMetadata(hist[0].metadata)).toEqual({
        type: 'batch_recharge',
        admin_id: adminId,
        reason: '批量发放',
      });
    }

    // 反向验证 savepoint：流水插入成功但随后的加余额失败时，已插入的流水也必须一并回滚
    const uOk = await UserService.createUser({ username: `b02_ch_sp_ok_${TS}`, password: 'Password123', credits: 0 });
    const uFailInc = await UserService.createUser({
      username: `b02_ch_sp_fail_${TS}`,
      password: 'Password123',
      credits: 0,
    });
    createdUserIds.push(uOk.id, uFailInc.id);

    const triggerName = `b02_fail_update_${TS}`;
    await db.raw(
      `CREATE TRIGGER ${triggerName} BEFORE UPDATE ON users WHEN NEW.id = ${uFailInc.id} BEGIN SELECT RAISE(ABORT, 'simulated_increment_failure'); END`
    );
    try {
      const spResult = await UserService.batchRecharge([uOk.id, uFailInc.id], 40, adminId, '子事务回滚测试');
      expect(spResult.recharged).toEqual([uOk.id]);
      expect(spResult.failed).toHaveLength(1);
      expect(spResult.failed[0].userId).toBe(uFailInc.id);
      expect(spResult.recharged).not.toContain(uFailInc.id);

      // uFailInc 的流水和余额均被 savepoint 回滚
      const failRow = await db('users').where({ id: uFailInc.id }).first();
      expect(Number(failRow.credits)).toBe(0);
      expect(await db('credit_history').where({ user_id: uFailInc.id })).toHaveLength(0);

      // uOk 正常落账与写流水
      const okRow = await db('users').where({ id: uOk.id }).first();
      expect(Number(okRow.credits)).toBe(40);
      expect(await db('credit_history').where({ user_id: uOk.id })).toHaveLength(1);
    } finally {
      await db.raw(`DROP TRIGGER IF EXISTS ${triggerName}`);
    }
  });
});
