import { describe, expect, it } from 'vitest';
import { batchCreateUsersFormSchema, rechargeFormSchema, userEditFormSchema, userListParamsSchema } from '../schemas';

describe('userListParamsSchema', () => {
  it('空对象回落到默认值，筛选为 undefined', () => {
    expect(userListParamsSchema.parse({})).toEqual({
      page: 1,
      pageSize: 20,
      q: undefined,
      role: undefined,
      status: undefined,
      sort: 'created_at',
      order: 'desc',
    });
  });

  it('非法参数全部静默回落默认值，不抛错', () => {
    expect(
      userListParamsSchema.parse({
        page: 'abc',
        pageSize: '7',
        role: 'xxx',
        status: 'yyy',
        sort: 'nope',
        order: 'up',
        user: 'zz',
      })
    ).toEqual({
      page: 1,
      pageSize: 20,
      q: undefined,
      role: undefined,
      status: undefined,
      sort: 'created_at',
      order: 'desc',
    });
  });

  it('合法参数正确解析且不保留未声明的 user 字段', () => {
    const parsed = userListParamsSchema.parse({
      page: '3',
      pageSize: '50',
      q: '  alice  ',
      role: 'admin',
      status: 'inactive',
      sort: 'credits',
      order: 'asc',
      user: '12',
    });
    expect(parsed).toEqual({
      page: 3,
      pageSize: 50,
      q: 'alice',
      role: 'admin',
      status: 'inactive',
      sort: 'credits',
      order: 'asc',
    });
    expect('user' in parsed).toBe(false);
  });

  it('pageSize 仅允许 10 / 20 / 50 / 100', () => {
    expect(userListParamsSchema.parse({ pageSize: '10' }).pageSize).toBe(10);
    expect(userListParamsSchema.parse({ pageSize: '100' }).pageSize).toBe(100);
    expect(userListParamsSchema.parse({ pageSize: '25' }).pageSize).toBe(20);
  });
});

describe('userEditFormSchema', () => {
  const validBase = {
    email: 'a@example.com',
    role: 'user' as const,
    status: 'active' as const,
    webhook_url: 'https://hook.example.com/cb',
    password: '',
    allowCloud: false,
  };

  it('合法编辑输入通过（含空密码与 suspended 状态）', () => {
    expect(userEditFormSchema.safeParse(validBase).success).toBe(true);
    expect(
      userEditFormSchema.safeParse({ ...validBase, email: '', webhook_url: '', status: 'suspended' }).success
    ).toBe(true);
  });

  it('非法邮箱、Webhook 协议与长度报错', () => {
    const badEmail = userEditFormSchema.safeParse({ ...validBase, email: 'not-email' });
    expect(badEmail.success).toBe(false);
    if (!badEmail.success) expect(badEmail.error.issues[0]?.message).toBe('邮箱格式不正确');

    const badUrl = userEditFormSchema.safeParse({ ...validBase, webhook_url: 'not-a-url' });
    expect(badUrl.success).toBe(false);
    if (!badUrl.success) expect(badUrl.error.issues[0]?.message).toBe('Webhook URL 必须是合法的网址');

    const ftpUrl = userEditFormSchema.safeParse({ ...validBase, webhook_url: 'ftp://example.com/hook' });
    expect(ftpUrl.success).toBe(false);
    if (!ftpUrl.success) expect(ftpUrl.error.issues[0]?.message).toBe('Webhook URL 必须是 http(s) 地址');

    const longUrl = userEditFormSchema.safeParse({
      ...validBase,
      webhook_url: `https://example.com/${'a'.repeat(240)}`,
    });
    expect(longUrl.success).toBe(false);
  });

  it('非空新密码校验长度与复杂度', () => {
    const shortPwd = userEditFormSchema.safeParse({ ...validBase, password: 'Aa1' });
    expect(shortPwd.success).toBe(false);
    if (!shortPwd.success) expect(shortPwd.error.issues[0]?.message).toBe('密码至少 8 个字符');

    const weakPwd = userEditFormSchema.safeParse({ ...validBase, password: 'abcdefghijkl' });
    expect(weakPwd.success).toBe(false);
    if (!weakPwd.success) {
      expect(weakPwd.error.issues[0]?.message).toBe('密码必须包含大写字母、小写字母和数字');
    }

    expect(userEditFormSchema.safeParse({ ...validBase, password: 'Password123' }).success).toBe(true);
  });
});

describe('rechargeFormSchema', () => {
  it('校验边界值与错误文案', () => {
    expect(rechargeFormSchema.safeParse({ amount: '100', reason: '活动赠送' }).success).toBe(true);
    expect(rechargeFormSchema.safeParse({ amount: 1, reason: '' }).success).toBe(true);
    expect(rechargeFormSchema.safeParse({ amount: 1_000_000, reason: '' }).success).toBe(true);

    const empty = rechargeFormSchema.safeParse({ amount: '', reason: '' });
    expect(empty.success).toBe(false);
    if (!empty.success) expect(empty.error.issues[0]?.message).toBe('请输入充值金额');

    const decimal = rechargeFormSchema.safeParse({ amount: '12.5', reason: '' });
    expect(decimal.success).toBe(false);
    if (!decimal.success) expect(decimal.error.issues[0]?.message).toBe('充值金额必须是整数');

    const zero = rechargeFormSchema.safeParse({ amount: '0', reason: '' });
    expect(zero.success).toBe(false);
    if (!zero.success) expect(zero.error.issues[0]?.message).toBe('充值金额至少为 1');

    const tooLarge = rechargeFormSchema.safeParse({ amount: '1000001', reason: '' });
    expect(tooLarge.success).toBe(false);
    if (!tooLarge.success) expect(tooLarge.error.issues[0]?.message).toBe('单次充值不能超过 1,000,000');

    const longReason = rechargeFormSchema.safeParse({ amount: '10', reason: 'x'.repeat(501) });
    expect(longReason.success).toBe(false);
    if (!longReason.success) expect(longReason.error.issues[0]?.message).toBe('备注最多 500 个字符');
  });
});

describe('batchCreateUsersFormSchema', () => {
  const validRandom = {
    count: '5',
    prefix: '  zhang  ',
    role: 'user' as const,
    credits: '0',
    passwordMode: 'random' as const,
    password: '',
  };

  it('random 模式下去掉前缀首尾空格且不校验密码', () => {
    const res = batchCreateUsersFormSchema.safeParse(validRandom);
    expect(res.success).toBe(true);
    if (res.success) {
      expect(res.data.prefix).toBe('zhang');
      expect(res.data.count).toBe(5);
      expect(res.data.credits).toBe(0);
    }
  });

  it('数量 0 / 1 / 20 / 21 / 小数 / 空的边界校验', () => {
    expect(batchCreateUsersFormSchema.safeParse({ ...validRandom, count: '1' }).success).toBe(true);
    expect(batchCreateUsersFormSchema.safeParse({ ...validRandom, count: '20' }).success).toBe(true);

    const zero = batchCreateUsersFormSchema.safeParse({ ...validRandom, count: '0' });
    expect(zero.success).toBe(false);
    if (!zero.success) expect(zero.error.issues[0]?.message).toBe('数量不能少于 1');

    const over = batchCreateUsersFormSchema.safeParse({ ...validRandom, count: '21' });
    expect(over.success).toBe(false);
    if (!over.success) expect(over.error.issues[0]?.message).toBe('一次最多创建 20 个');

    const dec = batchCreateUsersFormSchema.safeParse({ ...validRandom, count: '1.5' });
    expect(dec.success).toBe(false);
    if (!dec.success) expect(dec.error.issues[0]?.message).toBe('数量必须是整数');

    const empty = batchCreateUsersFormSchema.safeParse({ ...validRandom, count: '' });
    expect(empty.success).toBe(false);
    if (!empty.success) expect(empty.error.issues[0]?.message).toBe('请输入数量');
  });

  it('前缀长度与字符规则', () => {
    expect(batchCreateUsersFormSchema.safeParse({ ...validRandom, prefix: 'abc' }).success).toBe(true);
    expect(batchCreateUsersFormSchema.safeParse({ ...validRandom, prefix: 'a'.repeat(30) }).success).toBe(true);

    const empty = batchCreateUsersFormSchema.safeParse({ ...validRandom, prefix: '   ' });
    expect(empty.success).toBe(false);
    if (!empty.success) expect(empty.error.issues[0]?.message).toBe('请输入用户名前缀');

    const short = batchCreateUsersFormSchema.safeParse({ ...validRandom, prefix: 'ab' });
    expect(short.success).toBe(false);
    if (!short.success) expect(short.error.issues[0]?.message).toBe('用户名前缀至少 3 个字符');

    const long = batchCreateUsersFormSchema.safeParse({ ...validRandom, prefix: 'a'.repeat(31) });
    expect(long.success).toBe(false);
    if (!long.success) expect(long.error.issues[0]?.message).toBe('用户名前缀最多 30 个字符');

    const badChar = batchCreateUsersFormSchema.safeParse({ ...validRandom, prefix: 'bad prefix!' });
    expect(badChar.success).toBe(false);
    if (!badChar.success) {
      expect(badChar.error.issues[0]?.message).toBe('用户名前缀只能包含字母、数字、下划线和横线');
    }

    const chinese = batchCreateUsersFormSchema.safeParse({ ...validRandom, prefix: '测试前缀' });
    expect(chinese.success).toBe(false);
    if (!chinese.success) {
      expect(chinese.error.issues[0]?.message).toBe('用户名前缀只能包含字母、数字、下划线和横线');
    }
  });

  it('积分负数 / 小数 / 空校验', () => {
    const neg = batchCreateUsersFormSchema.safeParse({ ...validRandom, credits: '-1' });
    expect(neg.success).toBe(false);
    if (!neg.success) expect(neg.error.issues[0]?.message).toBe('积分不能为负数');

    const dec = batchCreateUsersFormSchema.safeParse({ ...validRandom, credits: '1.5' });
    expect(dec.success).toBe(false);
    if (!dec.success) expect(dec.error.issues[0]?.message).toBe('积分必须是整数');

    const empty = batchCreateUsersFormSchema.safeParse({ ...validRandom, credits: '' });
    expect(empty.success).toBe(false);
    if (!empty.success) expect(empty.error.issues[0]?.message).toBe('请输入初始积分');
  });

  it('shared 模式下不合规密码错误落在 password 字段上', () => {
    const emptyPwd = batchCreateUsersFormSchema.safeParse({
      ...validRandom,
      passwordMode: 'shared',
      password: '',
      allowCloud: false,
    });
    expect(emptyPwd.success).toBe(false);
    if (!emptyPwd.success) {
      expect(emptyPwd.error.issues[0]?.path).toEqual(['password']);
      expect(emptyPwd.error.issues[0]?.message).toBe('密码至少 8 个字符');
    }

    const weakPwd = batchCreateUsersFormSchema.safeParse({
      ...validRandom,
      passwordMode: 'shared',
      password: 'alllowercase',
    });
    expect(weakPwd.success).toBe(false);
    if (!weakPwd.success) {
      expect(weakPwd.error.issues[0]?.path).toEqual(['password']);
      expect(weakPwd.error.issues[0]?.message).toBe('密码必须包含大写字母、小写字母和数字');
    }

    expect(
      batchCreateUsersFormSchema.safeParse({
        ...validRandom,
        passwordMode: 'shared',
        password: 'ValidPassword1',
      }).success
    ).toBe(true);
  });
});
