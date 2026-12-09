import { describe, expect, it } from 'vitest';
import { quickCreateUserFormSchema } from '../QuickCreateUserSchema';

describe('quickCreateUserFormSchema（快速创建用户的表单校验）', () => {
  const valid = { username: 'test_alice', password: 'Abcdef123abc', email: '', role: 'user', credits: '0' };

  function messageOf(input: Record<string, unknown>) {
    const result = quickCreateUserFormSchema.safeParse({ ...valid, ...input });
    return result.success ? null : result.error.issues[0]?.message;
  }

  it('整表合法：用户名和邮箱去空格，积分转成数字，角色只认 user / admin', () => {
    expect(
      quickCreateUserFormSchema.parse({ ...valid, username: ' test_alice ', email: ' a@b.c ', credits: '5' })
    ).toEqual({
      username: 'test_alice',
      password: 'Abcdef123abc',
      email: 'a@b.c',
      role: 'user',
      credits: 5,
    });
    expect(quickCreateUserFormSchema.parse({ ...valid, role: 'admin' }).role).toBe('admin');
    expect(messageOf({ role: 'owner' })).toBeTruthy();
  });

  it('用户名：必填、3～50 个字符、只能包含字母、数字、下划线、横线和中文', () => {
    expect(messageOf({ username: '' })).toBe('用户名至少 3 个字符');
    expect(messageOf({ username: 'ab' })).toBe('用户名至少 3 个字符');
    expect(messageOf({ username: 'a'.repeat(51) })).toBe('用户名最多 50 个字符');
    expect(messageOf({ username: 'a'.repeat(50) })).toBeNull();
    expect(messageOf({ username: '张三丰' })).toBeNull();
    expect(messageOf({ username: 'zhang san' })).toBe('用户名只能包含字母、数字、下划线、横线和中文');
  });

  it('密码：8～100 个字符，必须同时含大写、小写、数字', () => {
    expect(messageOf({ password: '' })).toBe('密码至少 8 个字符');
    expect(messageOf({ password: 'abcdef12' })).toBe('密码必须包含大写字母、小写字母和数字');
    expect(messageOf({ password: 'ABCDEF12' })).toBe('密码必须包含大写字母、小写字母和数字');
    expect(messageOf({ password: 'Abcdefgh' })).toBe('密码必须包含大写字母、小写字母和数字');
    expect(messageOf({ password: 'aB1'.repeat(34) })).toBe('密码最多 100 个字符');
    expect(messageOf({ password: 'aB1'.repeat(33) })).toBeNull();
  });

  it('邮箱：可以不填；填了必须是合法邮箱', () => {
    expect(messageOf({ email: '' })).toBeNull();
    expect(messageOf({ email: 'abc' })).toBe('邮箱格式不正确');
    expect(messageOf({ email: 'a@b' })).toBe('邮箱格式不正确');
    expect(messageOf({ email: 'a@b.c' })).toBeNull();
  });

  it('初始积分：空串按 0；必须是不小于 0 的整数', () => {
    expect(quickCreateUserFormSchema.parse({ ...valid, credits: '' }).credits).toBe(0);
    expect(messageOf({ credits: '-1' })).toBe('积分不能为负数');
    expect(messageOf({ credits: '1.5' })).toBe('积分必须是整数');
    expect(messageOf({ credits: 'abc' })).toBe('积分必须是整数');
  });
});
