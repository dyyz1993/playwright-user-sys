import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import { zodToJsonSchema } from 'zod-to-json-schema';
import {
  adminAddCreditsInputSchema,
  adminAddCreditsRequestSchema,
  adminBatchDeleteUsersInputSchema,
  adminBatchDeleteUsersSchema,
  adminBatchRechargeInputSchema,
  adminBatchRechargeSchema,
  adminUserExportQueryInputSchema,
  adminUserExportQuerySchema,
  MAX_BATCH_SIZE,
} from '../../../schemas/admin.schema.js';
import {
  MAX_PAGE_SIZE,
  MAX_SESSION_BATCH_SIZE,
  batchReleaseBodySchema,
  createTestMachinesBodySchema,
  createTestSessionsBodySchema,
  dateStringSchema,
  operationLogListQuerySchema,
  operationLogStatsQuerySchema,
  refreshSessionStatusBodySchema,
  sessionListQuerySchema,
  sessionStatsQuerySchema,
  storageCleanupAllBodySchema,
  storageCleanupBodySchema,
  storageStatsQuerySchema,
  userLogsQuerySchema,
  userSessionsQuerySchema,
} from '../../../schemas/admin-api.schema.js';

/** 所有 *InputSchema 都是给路由（zodToRequestSchema）用的，必须能转成 JSON Schema */
const routeInputSchemas: Record<string, z.ZodTypeAny> = {
  adminAddCreditsInputSchema,
  adminBatchDeleteUsersInputSchema,
  adminBatchRechargeInputSchema,
  adminUserExportQueryInputSchema,
};

function messages(error: z.ZodError): string[] {
  return error.issues.map((issue) => issue.message);
}

describe('路由用的 InputSchema 都能生成 JSON Schema', () => {
  it.each(Object.entries(routeInputSchemas))('%s', (_name, schema) => {
    expect(() => zodToJsonSchema(schema)).not.toThrow();
  });

  it('会话 / 日志 / 存储 / 测试数据的 InputSchema 也能生成', () => {
    for (const schema of [
      sessionListQuerySchema,
      operationLogListQuerySchema,
      storageStatsQuerySchema,
      createTestSessionsBodySchema,
    ]) {
      expect(() => zodToJsonSchema(schema)).not.toThrow();
    }
  });
});

describe('adminAddCreditsRequestSchema', () => {
  it('接受正整数金额和可选原因', () => {
    expect(adminAddCreditsRequestSchema.parse({ amount: 100 })).toEqual({ amount: 100 });
    expect(adminAddCreditsRequestSchema.parse({ amount: 1_000_000, reason: '奖励' })).toEqual({
      amount: 1_000_000,
      reason: '奖励',
    });
  });

  it.each([
    [0, '无效的点数金额'],
    [-1, '无效的点数金额'],
    [1.5, '无效的点数金额'],
    ['100', '无效的点数金额'],
    [null, '无效的点数金额'],
  ])('拒绝 amount=%s', (amount, message) => {
    const result = adminAddCreditsRequestSchema.safeParse({ amount });
    expect(result.success).toBe(false);
    if (!result.success) expect(messages(result.error)).toContain(message);
  });

  it('缺 amount 时报原来的文案', () => {
    const result = adminAddCreditsRequestSchema.safeParse({});
    expect(result.success).toBe(false);
    if (!result.success) expect(messages(result.error)).toContain('无效的点数金额');
  });

  it('金额超过 MAX_RECHARGE_AMOUNT 时拒绝', () => {
    const result = adminAddCreditsRequestSchema.safeParse({ amount: 1_000_001 });
    expect(result.success).toBe(false);
    if (!result.success) expect(messages(result.error)).toContain('单次充值金额不能超过 1,000,000');
  });

  it('路由用的 InputSchema 只管类型，越界留给 handler 报具体文案', () => {
    expect(adminAddCreditsInputSchema.safeParse({ amount: 1_000_001 }).success).toBe(true);
    expect(adminAddCreditsInputSchema.safeParse({ amount: '100' }).success).toBe(false);
  });
});

describe('adminBatchDeleteUsersSchema / adminBatchRechargeSchema', () => {
  it('接受正整数用户 ID 列表', () => {
    expect(adminBatchDeleteUsersSchema.parse({ userIds: [1, 2] })).toEqual({ userIds: [1, 2] });
    expect(adminBatchRechargeSchema.parse({ userIds: [1], credits: 10 })).toEqual({ userIds: [1], credits: 10 });
  });

  it('空列表沿用原来的 400 文案', () => {
    const del = adminBatchDeleteUsersSchema.safeParse({ userIds: [] });
    const recharge = adminBatchRechargeSchema.safeParse({ userIds: [], credits: 10 });
    expect(del.success).toBe(false);
    expect(recharge.success).toBe(false);
    if (!del.success) expect(messages(del.error)).toContain('请提供要删除的用户 ID 列表');
    if (!recharge.success) expect(messages(recharge.error)).toContain('请提供要充值的用户 ID 列表');
  });

  it.each([[0], [-5], [1.5], ['1'], [null]])('拒绝非法的用户 ID %s', (id) => {
    expect(adminBatchDeleteUsersSchema.safeParse({ userIds: [id] }).success).toBe(false);
    expect(adminBatchRechargeSchema.safeParse({ userIds: [id], credits: 10 }).success).toBe(false);
  });

  it('一次最多 100 个用户', () => {
    const ok = Array.from({ length: MAX_BATCH_SIZE }, (_, i) => i + 1);
    expect(adminBatchDeleteUsersSchema.safeParse({ userIds: ok }).success).toBe(true);
    expect(adminBatchDeleteUsersSchema.safeParse({ userIds: [...ok, 101] }).success).toBe(false);
    expect(adminBatchRechargeSchema.safeParse({ userIds: [...ok, 101], credits: 10 }).success).toBe(false);
  });

  it('批量充值的 credits 有上限、reason 长度上限 500', () => {
    expect(adminBatchRechargeSchema.safeParse({ userIds: [1], credits: 1_000_001 }).success).toBe(false);
    expect(adminBatchRechargeSchema.safeParse({ userIds: [1], credits: 0 }).success).toBe(false);
    expect(adminBatchRechargeSchema.safeParse({ userIds: [1], credits: 10, reason: 'r'.repeat(500) }).success).toBe(
      true
    );
    const tooLong = adminBatchRechargeSchema.safeParse({ userIds: [1], credits: 10, reason: 'r'.repeat(501) });
    expect(tooLong.success).toBe(false);
    if (!tooLong.success) expect(messages(tooLong.error)).toContain('充值原因不能超过 500 个字符');
  });
});

describe('adminUserExportQuerySchema', () => {
  it('空串表示不过滤（页面下拉框"全部"的取值）', () => {
    expect(adminUserExportQuerySchema.parse({ role: '', status: '' })).toEqual({ role: '', status: '' });
    expect(adminUserExportQuerySchema.parse({ search: 'a', role: 'admin', status: 'inactive' })).toEqual({
      search: 'a',
      role: 'admin',
      status: 'inactive',
    });
    expect(adminUserExportQuerySchema.parse({})).toEqual({});
  });

  it.each(['root', 'ADMIN', null])('拒绝非法 role=%s', (role) => {
    expect(adminUserExportQuerySchema.safeParse({ role }).success).toBe(false);
  });

  it('拒绝非法 status', () => {
    expect(adminUserExportQuerySchema.safeParse({ status: 'disabled' }).success).toBe(false);
  });
});

describe('分页查询参数', () => {
  it('用户会话 / 日志列表缺省第 1 页、每页 10 条', () => {
    expect(userSessionsQuerySchema.parse({})).toEqual({ page: 1, limit: 10 });
    expect(userLogsQuerySchema.parse({ page: '3', limit: '50' })).toEqual({ page: 3, limit: 50 });
  });

  it('会话列表缺省第 1 页、每页 20 条，枚举值与页面下拉框一致', () => {
    expect(sessionListQuerySchema.parse({})).toMatchObject({ page: 1, limit: 20 });
    expect(
      sessionListQuerySchema.parse({
        page: '2',
        limit: '20',
        sort: 'duration',
        order: 'asc',
        status: 'error',
        userId: '7',
        startDate: '2026-12-01',
        endDate: '2026-12-05T23:59:59+08:00',
        dateRange: 'yesterday',
      })
    ).toEqual({
      page: 2,
      limit: 20,
      sort: 'duration',
      order: 'asc',
      status: 'error',
      userId: 7,
      startDate: '2026-12-01',
      endDate: '2026-12-05T23:59:59+08:00',
      dateRange: 'yesterday',
    });
  });

  it.each(['dateRange=hack', 'dateRange=last_7_days', 'status=running', 'sort=password; DROP TABLE', 'order=up'])(
    '会话列表拒绝 %s',
    (pair) => {
      const [key, value] = pair.split('=') as [string, string];
      const result = sessionListQuerySchema.safeParse({ [key]: value });
      expect(result.success).toBe(false);
      if (!result.success) expect(messages(result.error)[0]).toMatch(/^无效的/);
    }
  );

  it('会话列表里的空串（下拉框"全部"）表示不筛选', () => {
    expect(sessionListQuerySchema.parse({ sort: '', order: '', status: '', userId: '' })).toEqual({
      page: 1,
      limit: 20,
      sort: '',
      order: '',
      status: '',
    });
  });

  it.each([
    ['page', 'abc'],
    ['page', '1.5'],
    ['page', '0'],
    ['limit', 'abc'],
    ['limit', '0'],
    ['limit', String(MAX_PAGE_SIZE + 1)],
  ])('会话列表拒绝 %s=%s', (key, value) => {
    expect(sessionListQuerySchema.safeParse({ [key]: value }).success).toBe(false);
  });

  it('每页条数允许到 500', () => {
    expect(sessionListQuerySchema.safeParse({ limit: String(MAX_PAGE_SIZE) }).success).toBe(true);
  });

  it('操作日志列表沿用夹紧规则：page 夹到 ≥1，limit 夹到 1..100', () => {
    expect(operationLogListQuerySchema.parse({})).toEqual({ page: 1, limit: 20 });
    expect(operationLogListQuerySchema.parse({ page: '-3', limit: '9999' })).toMatchObject({ page: 1, limit: 100 });
    expect(operationLogListQuerySchema.safeParse({ page: 'abc' }).success).toBe(false);
  });

  it('统计接口的 dateRange 取值与列表一致，支持 yesterday 和起止日期', () => {
    expect(sessionStatsQuerySchema.parse({ dateRange: 'yesterday', startDate: '2026-12-01' })).toEqual({
      dateRange: 'yesterday',
      startDate: '2026-12-01',
    });
    expect(sessionStatsQuerySchema.safeParse({ dateRange: 'year' }).success).toBe(false);
    expect(operationLogStatsQuerySchema.safeParse({ dateRange: 'month' }).success).toBe(true);
    expect(
      operationLogStatsQuerySchema.parse({
        dateRange: 'yesterday',
        startDate: '2026-12-01',
        endDate: '2026-12-05',
      })
    ).toEqual({
      dateRange: 'yesterday',
      startDate: '2026-12-01',
      endDate: '2026-12-05',
    });
    expect(operationLogStatsQuerySchema.safeParse({ dateRange: 'year' }).success).toBe(false);
    expect(operationLogStatsQuerySchema.safeParse({ startDate: 'bad-date' }).success).toBe(false);
  });

  it('存储统计：缺省第 1 页、每页 20 条，排序字段与页面一致', () => {
    expect(storageStatsQuerySchema.parse({})).toEqual({ page: 1, limit: 20 });
    expect(storageStatsQuerySchema.parse({ userId: '3', sortBy: 'sessionsSize', sortOrder: 'asc' })).toEqual({
      page: 1,
      limit: 20,
      userId: 3,
      sortBy: 'sessionsSize',
      sortOrder: 'asc',
    });
    expect(storageStatsQuerySchema.safeParse({ sortBy: 'email' }).success).toBe(false);
    expect(storageStatsQuerySchema.safeParse({ userId: '-1' }).success).toBe(false);
  });
});

describe('dateStringSchema', () => {
  it('接受 YYYY-MM-DD 和带时区的 ISO 时间', () => {
    expect(dateStringSchema.safeParse('2026-12-05').success).toBe(true);
    expect(dateStringSchema.safeParse('2026-12-05T10:00:00Z').success).toBe(true);
    expect(dateStringSchema.safeParse('2026-12-05T10:00:00+08:00').success).toBe(true);
  });

  it.each(['not-a-date', '2026-13-45', '05/12/2026', '2026-12-05 10:00', '', '1e309'])('拒绝 %s', (value) => {
    // 这些值以前会被 new Date(x) 变成 Invalid Date 或被当成相对日期解析
    expect(dateStringSchema.safeParse(value).success).toBe(false);
  });
});

describe('会话 id 相关', () => {
  // 路由里的 :id 用的 sessionIdParamSchema 在 common.schema.ts，用例见 core-api-validation.test.ts
  it('批量结束 / 刷新状态的 sessionIds 必填且非空', () => {
    expect(batchReleaseBodySchema.parse({ sessionIds: ['a-b_c.d:e@1'] })).toEqual({ sessionIds: ['a-b_c.d:e@1'] });
    for (const bad of [[], [''], ['has space'], ['x'.repeat(129)]]) {
      const empty = batchReleaseBodySchema.safeParse({ sessionIds: bad });
      expect(empty.success).toBe(false);
    }
    const empty = batchReleaseBodySchema.safeParse({ sessionIds: [] });
    if (!empty.success) expect(messages(empty.error)).toContain('请提供要结束的会话 ID 列表');
    expect(batchReleaseBodySchema.safeParse({}).success).toBe(false);
    const refreshEmpty = refreshSessionStatusBodySchema.safeParse({ sessionIds: [] });
    if (!refreshEmpty.success) expect(messages(refreshEmpty.error)).toContain('请提供要刷新的会话 ID 列表');
  });

  it('批量会话操作有数量上限', () => {
    const ids = Array.from({ length: MAX_SESSION_BATCH_SIZE }, (_, i) => `id-${i}`);
    expect(batchReleaseBodySchema.safeParse({ sessionIds: ids }).success).toBe(true);
    expect(batchReleaseBodySchema.safeParse({ sessionIds: [...ids, 'more'] }).success).toBe(false);
  });
});

describe('存储清理', () => {
  it('cleanup 接受正整数用户 ID 和三种类型', () => {
    for (const type of ['sessions', 'shared', 'all']) {
      expect(storageCleanupBodySchema.parse({ userIds: [1], type })).toEqual({ userIds: [1], type });
    }
  });

  it('cleanup 拒绝空列表 / 非法 ID / 非法类型', () => {
    const empty = storageCleanupBodySchema.safeParse({ userIds: [], type: 'all' });
    expect(empty.success).toBe(false);
    if (!empty.success) expect(messages(empty.error)).toContain('请提供要清理的用户 ID 列表');
    expect(storageCleanupBodySchema.safeParse({ userIds: [0], type: 'all' }).success).toBe(false);
    const type = storageCleanupBodySchema.safeParse({ userIds: [1], type: 'invalid' });
    expect(type.success).toBe(false);
    if (!type.success) expect(messages(type.error)).toEqual(['无效的清理类型']);
  });

  it('cleanup-all 的 days 取 1..3650，不传也合法', () => {
    expect(storageCleanupAllBodySchema.parse({})).toEqual({});
    expect(storageCleanupAllBodySchema.parse({ days: 30 })).toEqual({ days: 30 });
    expect(storageCleanupAllBodySchema.parse({ days: 3650 })).toEqual({ days: 3650 });
    for (const days of [0, -1, 3651, 1.5, '30', null]) {
      expect(storageCleanupAllBodySchema.safeParse({ days }).success).toBe(false);
    }
  });
});

describe('测试数据接口', () => {
  it('count 缺省 1，user_id 缺省 1', () => {
    expect(createTestSessionsBodySchema.parse({})).toEqual({ count: 1, user_id: 1 });
    expect(createTestSessionsBodySchema.parse({ count: 50, user_id: 7 })).toEqual({ count: 50, user_id: 7 });
    expect(createTestMachinesBodySchema.parse({ count: 3 })).toEqual({ count: 3 });
  });

  it.each([0, -1, 51, 1.5, '5', null, Number.MAX_SAFE_INTEGER])('count=%s 被拒绝', (count) => {
    expect(createTestSessionsBodySchema.safeParse({ count }).success).toBe(false);
    expect(createTestMachinesBodySchema.safeParse({ count }).success).toBe(false);
  });

  it('user_id 必须是正整数', () => {
    expect(createTestSessionsBodySchema.safeParse({ user_id: 0 }).success).toBe(false);
    expect(createTestSessionsBodySchema.safeParse({ user_id: 'abc' }).success).toBe(false);
  });
});
