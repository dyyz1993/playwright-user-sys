import { describe, expect, it } from 'vitest';
import { quickRechargeFormSchema } from '../schemas';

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
