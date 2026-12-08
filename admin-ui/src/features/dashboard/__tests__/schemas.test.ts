import { describe, expect, it } from 'vitest';
import { quickCreateUserFormSchema, quickRechargeFormSchema } from '../schemas';

describe('quickRechargeFormSchema', () => {
  it('拒绝缺少或不合法的 userId', () => {
    const missing = quickRechargeFormSchema.safeParse({ amount: 100, reason: '' });
    expect(missing.success).toBe(false);
    if (!missing.success) {
      expect(missing.error.issues[0]?.message).toBe('请选择用户');
    }

    const zero = quickRechargeFormSchema.safeParse({ userId: 0, amount: 100, reason: '' });
    expect(zero.success).toBe(false);
    if (!zero.success) {
      expect(zero.error.issues[0]?.message).toBe('请选择用户');
    }
  });

  it('校验充值金额边界与类型（0 / 1 / 1,000,000 / 1,000,001 / 小数 / 空）', () => {
    expect(quickRechargeFormSchema.safeParse({ userId: 1, amount: 1, reason: '' }).success).toBe(true);
    expect(quickRechargeFormSchema.safeParse({ userId: 1, amount: 1_000_000, reason: '' }).success).toBe(true);

    const zero = quickRechargeFormSchema.safeParse({ userId: 1, amount: 0, reason: '' });
    expect(zero.success).toBe(false);
    if (!zero.success) expect(zero.error.issues[0]?.message).toBe('充值金额至少为 1');

    const tooLarge = quickRechargeFormSchema.safeParse({ userId: 1, amount: 1_000_001, reason: '' });
    expect(tooLarge.success).toBe(false);
    if (!tooLarge.success) expect(tooLarge.error.issues[0]?.message).toBe('单次充值不能超过 1,000,000');

    const decimal = quickRechargeFormSchema.safeParse({ userId: 1, amount: 1.5, reason: '' });
    expect(decimal.success).toBe(false);
    if (!decimal.success) expect(decimal.error.issues[0]?.message).toBe('充值金额必须是整数');

    const empty = quickRechargeFormSchema.safeParse({ userId: 1, amount: '', reason: '' });
    expect(empty.success).toBe(false);
    if (!empty.success) expect(empty.error.issues[0]?.message).toBe('请输入充值金额');

    const notNum = quickRechargeFormSchema.safeParse({ userId: 1, amount: 'abc', reason: '' });
    expect(notNum.success).toBe(false);
    if (!notNum.success) expect(notNum.error.issues[0]?.message).toBe('请输入充值金额');
  });

  it('校验备注长度（500 通过，501 拒绝）并去除首尾空格', () => {
    const exact = quickRechargeFormSchema.safeParse({
      userId: 1,
      amount: 100,
      reason: `  ${'a'.repeat(500)}  `,
    });
    expect(exact.success).toBe(true);
    if (exact.success) expect(exact.data.reason.length).toBe(500);

    const tooLong = quickRechargeFormSchema.safeParse({
      userId: 1,
      amount: 100,
      reason: 'a'.repeat(501),
    });
    expect(tooLong.success).toBe(false);
    if (!tooLong.success) expect(tooLong.error.issues[0]?.message).toBe('备注最多 500 个字符');
  });
});

describe('quickCreateUserFormSchema', () => {
  it('校验用户名长度、字符集并 trim', () => {
    const ok = quickCreateUserFormSchema.safeParse({
      username: '  张_三-01  ',
      password: 'Password123',
      email: '',
      role: 'user',
      credits: 0,
    });
    expect(ok.success).toBe(true);
    if (ok.success) expect(ok.data.username).toBe('张_三-01');

    const short = quickCreateUserFormSchema.safeParse({
      username: 'ab',
      password: 'Password123',
      email: '',
      role: 'user',
      credits: 0,
    });
    expect(short.success).toBe(false);
    if (!short.success) expect(short.error.issues[0]?.message).toBe('用户名至少 3 个字符');

    const long = quickCreateUserFormSchema.safeParse({
      username: 'a'.repeat(51),
      password: 'Password123',
      email: '',
      role: 'user',
      credits: 0,
    });
    expect(long.success).toBe(false);
    if (!long.success) expect(long.error.issues[0]?.message).toBe('用户名最多 50 个字符');

    const invalid = quickCreateUserFormSchema.safeParse({
      username: 'bad name!',
      password: 'Password123',
      email: '',
      role: 'user',
      credits: 0,
    });
    expect(invalid.success).toBe(false);
    if (!invalid.success) {
      expect(invalid.error.issues[0]?.message).toBe('用户名只能包含字母、数字、下划线、横线和中文');
    }
  });

  it('校验密码规则、邮箱选填与初始积分非负整数', () => {
    const weakPwd = quickCreateUserFormSchema.safeParse({
      username: 'zhang_san',
      password: 'lowercase123',
      email: '',
      role: 'user',
      credits: 0,
    });
    expect(weakPwd.success).toBe(false);
    if (!weakPwd.success) {
      expect(weakPwd.error.issues[0]?.message).toBe('密码必须包含大写字母、小写字母和数字');
    }

    const shortPwd = quickCreateUserFormSchema.safeParse({
      username: 'zhang_san',
      password: 'Ab1',
      email: 'not-an-email',
      role: 'user',
      credits: -1,
    });
    expect(shortPwd.success).toBe(false);
    if (!shortPwd.success) {
      const messages = shortPwd.error.issues.map((item) => item.message);
      expect(messages).toContain('密码至少 8 个字符');
      expect(messages).toContain('邮箱格式不正确');
      expect(messages).toContain('积分不能为负数');
    }

    const floatCredits = quickCreateUserFormSchema.safeParse({
      username: 'zhang_san',
      password: 'Password123',
      email: 'ok@example.com',
      role: 'admin',
      credits: 1.5,
    });
    expect(floatCredits.success).toBe(false);
    if (!floatCredits.success) {
      expect(floatCredits.error.issues[0]?.message).toBe('积分必须是整数');
    }
  });
});
