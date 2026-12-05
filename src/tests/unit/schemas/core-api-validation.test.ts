import { describe, it, expect } from 'vitest';
import { sessionIdParamSchema, machineIdParamSchema, apiKeyHeaderSchema } from '../../../schemas/common.schema.js';
import { updateProfileRequestSchema, changePasswordRequestSchema } from '../../../schemas/user.schema.js';
import { sessionListQuerySchema, sessionListQueryInputSchema } from '../../../schemas/session.schema.js';
import { cleanupMachinesRequestSchema } from '../../../schemas/machine.schema.js';
import { zodToRequestSchema } from '../../../schemas/route-schema.js';

const UUID = '3f2b8c64-9d1e-4a7b-8c2d-0e5f6a7b8c9d';

describe('sessionIdParamSchema', () => {
  it('接受 uuid（大小写都行）', () => {
    expect(sessionIdParamSchema.parse({ id: UUID }).id).toBe(UUID);
    expect(sessionIdParamSchema.safeParse({ id: UUID.toUpperCase() }).success).toBe(true);
  });

  it.each([['session-123'], ['non-existent-id'], [''], [UUID.slice(0, 35)]])('拒绝非 uuid 的会话 id %j', (id) => {
    const result = sessionIdParamSchema.safeParse({ id });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0].message).toBe('无效的会话 ID');
  });

  it('路由层 JSON Schema 用 pattern 表达，不依赖 Ajv 的 format', () => {
    const json = zodToRequestSchema(sessionIdParamSchema) as { properties: { id: Record<string, unknown> } };
    expect(json.properties.id.pattern).toContain('[0-9a-fA-F]');
    expect(json.properties.id.format).toBeUndefined();
  });
});

describe('machineIdParamSchema', () => {
  it.each([['machine-1730000000000'], ['3f2b8c64-9d1e-4a7b-8c2d-0e5f6a7b8c9d'], ['Machine_A'], ['a'.repeat(64)]])(
    '接受安全字符组成的机器 id %j',
    (id) => {
      expect(machineIdParamSchema.safeParse({ id }).success).toBe(true);
    }
  );

  it.each([
    // 已知坏样本：会进文件路径 / 日志的字符
    ['../../etc/passwd'],
    ['machine id'], // 空格
    ['a\nb'],
    ['m1;rm -rf'],
    [''],
    ['a'.repeat(65)],
  ])('拒绝带路径 / 控制字符 / 超长的机器 id %j', (id) => {
    expect(machineIdParamSchema.safeParse({ id }).success).toBe(false);
  });
});

describe('apiKeyHeaderSchema', () => {
  it('x-api-key 非空即可', () => {
    expect(apiKeyHeaderSchema.parse({ 'x-api-key': 'k' })['x-api-key']).toBe('k');
  });

  it('缺失和空串都拒绝', () => {
    expect(apiKeyHeaderSchema.safeParse({}).success).toBe(false);
    expect(apiKeyHeaderSchema.safeParse({ 'x-api-key': '' }).success).toBe(false);
  });
});

describe('updateProfileRequestSchema（PUT /api/users/me）', () => {
  it('合法的 http(s) webhook_url 和 email 原样通过', () => {
    const parsed = updateProfileRequestSchema.parse({
      email: 'a@example.com',
      webhook_url: 'https://hooks.example.com/x?token=1',
    });
    expect(parsed).toEqual({ email: 'a@example.com', webhook_url: 'https://hooks.example.com/x?token=1' });
    expect(updateProfileRequestSchema.parse({ webhook_url: 'http://example.com/hook' }).webhook_url).toBe(
      'http://example.com/hook'
    );
  });

  it.each([
    ['javascript:alert(1)'],
    ['file:///etc/passwd'],
    ['gopher://127.0.0.1:6379/_'],
    ['ftp://example.com/x'],
    ['not a url'],
    ['example.com/hook'],
    ['https://' + 'a'.repeat(2048)],
  ])('webhook_url 不是 http(s) 地址 → 拒绝：%s', (webhook_url) => {
    expect(updateProfileRequestSchema.safeParse({ webhook_url }).success).toBe(false);
  });

  it('个人资料页没填时提交的是空串：归一成 null（= 清空）', () => {
    expect(updateProfileRequestSchema.parse({ email: '', webhook_url: '' })).toEqual({
      email: null,
      webhook_url: null,
    });
  });

  it('显式 null 表示清空；没传的字段保持 undefined（不更新）', () => {
    expect(updateProfileRequestSchema.parse({ email: null })).toEqual({ email: null });
    const parsed = updateProfileRequestSchema.parse({ email: 'a@example.com' });
    expect(parsed.webhook_url).toBeUndefined();
  });

  it('空 body 也合法（只刷新 updated_at，沿用原行为）', () => {
    expect(updateProfileRequestSchema.parse({})).toEqual({});
  });

  it.each([['not-an-email'], ['a@'], [' ']])('email 格式不对 → 拒绝：%j', (email) => {
    expect(updateProfileRequestSchema.safeParse({ email }).success).toBe(false);
  });
});

describe('changePasswordRequestSchema（PUT /api/users/me/password）', () => {
  const ok = { current_password: 'OldPass1', new_password: 'NewPass123' };

  it('合法请求通过', () => {
    expect(changePasswordRequestSchema.parse(ok)).toEqual(ok);
  });

  it.each([
    ['空当前密码', { current_password: '' }],
    ['缺少当前密码', { new_password: 'NewPass123' }],
    ['新密码太短', { current_password: 'OldPass1', new_password: 'Aa1' }],
    ['新密码没有大写', { current_password: 'OldPass1', new_password: 'newpass123' }],
    ['新密码没有数字', { current_password: 'OldPass1', new_password: 'NewPassword' }],
    ['新密码不是字符串', { current_password: 'OldPass1', new_password: 12345678 }],
    ['新密码超过 100 位', { current_password: 'OldPass1', new_password: 'Aa1' + 'x'.repeat(100) }],
  ])('%s → 拒绝', (_name, body) => {
    expect(changePasswordRequestSchema.safeParse(body).success).toBe(false);
  });
});

describe('sessionListQuerySchema（GET /api/sessions）', () => {
  it('不传任何参数 → 全部默认值', () => {
    expect(sessionListQuerySchema.parse({})).toEqual({ page: '1', limit: '10', sort: 'created_at', order: 'desc' });
  });

  it('合法的 page/limit/sort/order 原样下传', () => {
    expect(sessionListQuerySchema.parse({ page: '3', limit: '50', sort: 'duration', order: 'asc' })).toEqual({
      page: '3',
      limit: '50',
      sort: 'duration',
      order: 'asc',
    });
  });

  // 原行为（session-queries.model.ts）：非法的 sort / order 不报错，回落默认值；order 大小写不敏感
  it('非法 sort 夹紧成 created_at，不报错', () => {
    // 已知坏样本：SQL 关键字 / 任意列名
    for (const sort of ['password', 'id; DROP TABLE sessions', '', 'created_at ']) {
      expect(sessionListQuerySchema.parse({ sort }).sort, JSON.stringify(sort)).toBe('created_at');
    }
  });

  it('非法 order 夹紧成 desc，大小写不敏感', () => {
    for (const order of ['sideways', '', 'ASCENDING']) {
      expect(sessionListQuerySchema.parse({ order }).order, JSON.stringify(order)).toBe('desc');
    }
    expect(sessionListQuerySchema.parse({ order: 'ASC' }).order).toBe('asc');
    expect(sessionListQuerySchema.parse({ order: 'DESC' }).order).toBe('desc');
  });

  it('page / limit 非法或越界时回落默认值，limit 上限 100', () => {
    expect(sessionListQuerySchema.parse({ page: 'abc', limit: 'abc' })).toMatchObject({ page: '1', limit: '10' });
    expect(sessionListQuerySchema.parse({ page: '0', limit: '0' })).toMatchObject({ page: '1', limit: '10' });
    expect(sessionListQuerySchema.parse({ page: '-5', limit: '5000' })).toMatchObject({ page: '1', limit: '100' });
  });

  it('status 只接受 SessionStatus 的取值', () => {
    for (const status of ['created', 'connected', 'disconnected', 'expired', 'error', 'completed']) {
      expect(sessionListQueryInputSchema.safeParse({ status }).success, status).toBe(true);
    }
    for (const status of ['active', 'all', '']) {
      expect(sessionListQueryInputSchema.safeParse({ status }).success, status).toBe(false);
    }
  });

  it('非字符串的 query（重复参数被解析成数组）→ 拒绝', () => {
    expect(sessionListQuerySchema.safeParse({ page: ['1', '2'] }).success).toBe(false);
  });
});

describe('cleanupMachinesRequestSchema（POST /api/machines/cleanup）', () => {
  it('1..365 的整数通过；不传默认 30', () => {
    expect(cleanupMachinesRequestSchema.parse({ daysThreshold: 1 }).daysThreshold).toBe(1);
    expect(cleanupMachinesRequestSchema.parse({ daysThreshold: 365 }).daysThreshold).toBe(365);
    expect(cleanupMachinesRequestSchema.parse({}).daysThreshold).toBe(30);
  });

  it.each([
    ['0', 0],
    ['-1', -1],
    ['366', 366],
    ['小数 1.5', 1.5],
    ['字符串', '30'],
    ['Infinity', Number.POSITIVE_INFINITY],
  ])('daysThreshold = %s → 拒绝', (_name, daysThreshold) => {
    expect(cleanupMachinesRequestSchema.safeParse({ daysThreshold }).success).toBe(false);
  });
});
