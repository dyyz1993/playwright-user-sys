import { describe, expect, it } from 'vitest';
import { ApiError } from '@/api/errors';
import { buildUsersExportUrl } from '../api';
import {
  buildBatchCopyLine,
  buildBatchCreateCsv,
  buildBatchUsernames,
  buildCreateUserBody,
  buildRechargeBody,
  formatDeleteUserError,
  formatUserNameSummary,
  getChangedFields,
  maskRevealedApiKey,
  parseDrawerUserId,
  toUserListQuery,
} from '../utils';

describe('toUserListQuery', () => {
  it('省略为 undefined 的筛选字段，并将 page/limit 转为接口字符串参数', () => {
    expect(
      toUserListQuery({
        page: 1,
        pageSize: 20,
        q: undefined,
        role: undefined,
        status: undefined,
        sort: 'created_at',
        order: 'desc',
      })
    ).toEqual({
      page: '1',
      limit: '20',
      sort: 'created_at',
      order: 'desc',
    });
  });

  it('带筛选条件时正确映射 search / role / status', () => {
    expect(
      toUserListQuery({
        page: 2,
        pageSize: 50,
        q: 'alice',
        role: 'admin',
        status: 'active',
        sort: 'credits',
        order: 'asc',
      })
    ).toEqual({
      page: '2',
      limit: '50',
      sort: 'credits',
      order: 'asc',
      search: 'alice',
      role: 'admin',
      status: 'active',
    });
  });
});

describe('buildRechargeBody & buildCreateUserBody', () => {
  it('备注为空或仅空白时不带 reason', () => {
    expect(buildRechargeBody({ amount: 100, reason: '' })).toEqual({ amount: 100 });
    expect(buildRechargeBody({ amount: 100, reason: '   ' })).toEqual({ amount: 100 });
    expect(buildRechargeBody({ amount: 500, reason: '  促销赠送  ' })).toEqual({
      amount: 500,
      reason: '促销赠送',
    });
  });

  it('创建用户请求体邮箱为空时不带 email', () => {
    expect(
      buildCreateUserBody({
        username: 'zhang-01',
        password: 'Password123',
        role: 'user',
        credits: 0,
      })
    ).toEqual({
      username: 'zhang-01',
      password: 'Password123',
      role: 'user',
      credits: 0,
    });
    expect(
      buildCreateUserBody({
        username: 'zhang-01',
        password: 'Password123',
        role: 'admin',
        email: '  a@example.com  ',
        credits: 100,
      })
    ).toEqual({
      username: 'zhang-01',
      password: 'Password123',
      role: 'admin',
      email: 'a@example.com',
      credits: 100,
    });
  });
});

describe('getChangedFields', () => {
  const initial = {
    email: 'a@example.com',
    role: 'user' as const,
    status: 'active' as const,
    webhook_url: 'https://hook.example.com/a',
    password: '',
    allowCloud: false,
  };

  it('无改动返回空对象', () => {
    expect(getChangedFields(initial, { ...initial })).toEqual({});
  });

  it('只改邮箱或只改角色时仅包含该字段', () => {
    expect(getChangedFields(initial, { ...initial, email: 'b@example.com' })).toEqual({
      email: 'b@example.com',
    });
    expect(getChangedFields(initial, { ...initial, role: 'admin' })).toEqual({
      role: 'admin',
    });
  });

  it('开启「允许使用云端浏览器」只包含 allowCloud 字段', () => {
    expect(getChangedFields(initial, { ...initial, allowCloud: true })).toEqual({
      allowCloud: true,
    });
  });

  it('从有值清空邮箱与 Webhook 产生空字符串，初始为空且未填不发送', () => {
    expect(getChangedFields(initial, { ...initial, email: '', webhook_url: '' })).toEqual({
      email: '',
      webhook_url: '',
    });
    const emptyInitial = { ...initial, email: '', webhook_url: '' };
    expect(getChangedFields(emptyInitial, { ...emptyInitial })).toEqual({});
  });

  it('suspended 状态处理与密码字段规则', () => {
    const suspendedInitial = { ...initial, status: 'suspended' as const };
    expect(getChangedFields(suspendedInitial, { ...suspendedInitial })).toEqual({});
    expect(getChangedFields(suspendedInitial, { ...suspendedInitial, status: 'active' })).toEqual({
      status: 'active',
    });
    expect(getChangedFields(initial, { ...initial, status: 'suspended' })).toEqual({});
    expect(getChangedFields(initial, { ...initial, password: 'NewPassword1' })).toEqual({
      password: 'NewPassword1',
    });
  });
});

describe('buildUsersExportUrl', () => {
  it('无筛选时不带查询串', () => {
    expect(buildUsersExportUrl({})).toBe('/api/admin/users/export');
    expect(buildUsersExportUrl({ q: '', role: undefined, status: undefined })).toBe('/api/admin/users/export');
  });

  it('有筛选时按 search / role / status 顺序编码', () => {
    expect(buildUsersExportUrl({ q: 'e2e 测试', role: 'user', status: 'active' })).toBe(
      '/api/admin/users/export?search=e2e+%E6%B5%8B%E8%AF%95&role=user&status=active'
    );
  });
});

describe('批量创建辅助函数', () => {
  it('buildBatchUsernames 两位补零并支持边界 1 和 20', () => {
    expect(buildBatchUsernames('zhang', 3)).toEqual(['zhang-01', 'zhang-02', 'zhang-03']);
    expect(buildBatchUsernames('solo', 1)).toEqual(['solo-01']);
    const twenty = buildBatchUsernames('u', 20);
    expect(twenty).toHaveLength(20);
    expect(twenty[0]).toBe('u-01');
    expect(twenty[19]).toBe('u-20');
  });

  it('buildBatchCopyLine 三项制表符分隔', () => {
    expect(
      buildBatchCopyLine({
        username: 'zhang-01',
        ok: true,
        password: 'Password123',
        apiKey: 'sk-1234',
      })
    ).toBe('zhang-01\tPassword123\tsk-1234');
  });

  it('buildBatchCreateCsv 仅含成功行、含表头、特殊字符加引号、无多余空行', () => {
    const csv = buildBatchCreateCsv([
      { username: 'u-01', ok: true, password: 'P1,a"b', apiKey: 'key-1\nline2' },
      { username: 'u-02', ok: false, error: '用户名已存在' },
      { username: 'u-03', ok: true, password: 'Password3', apiKey: 'key-3' },
    ]);
    expect(csv).toBe('用户名,初始密码,API Key\nu-01,"P1,a""b","key-1\nline2"\nu-03,Password3,key-3');
  });
});

describe('其他工具函数', () => {
  it('parseDrawerUserId 拒绝非法值、0、负数、小数', () => {
    expect(parseDrawerUserId('12')).toBe(12);
    expect(parseDrawerUserId('zz')).toBeNull();
    expect(parseDrawerUserId('0')).toBeNull();
    expect(parseDrawerUserId('-5')).toBeNull();
    expect(parseDrawerUserId('1.5')).toBeNull();
    expect(parseDrawerUserId(null)).toBeNull();
    expect(parseDrawerUserId('')).toBeNull();
  });

  it('maskRevealedApiKey 与 formatUserNameSummary 与 formatDeleteUserError', () => {
    expect(maskRevealedApiKey('sk-1234567890abcd')).toBe('sk-1…abcd');
    expect(maskRevealedApiKey('short')).toBe('•••••');
    expect(
      formatUserNameSummary([
        { id: 1, username: 'a' },
        { id: 2, username: 'b' },
      ])
    ).toBe('a、b');
    expect(
      formatUserNameSummary([
        { id: 1, username: 'u1' },
        { id: 2, username: 'u2' },
        { id: 3, username: 'u3' },
        { id: 4, username: 'u4' },
        { id: 5, username: 'u5' },
        { id: 6, username: 'u6' },
      ])
    ).toBe('u1、u2、u3、u4、u5 等 6 人');
    expect(formatDeleteUserError(new ApiError(409, 'user_has_active_sessions'))).toBe(
      '该用户还有进行中的会话，请先结束'
    );
    expect(formatDeleteUserError(new ApiError(500, '删除用户失败'))).toBe('删除用户失败');
  });
});
