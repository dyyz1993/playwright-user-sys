import { describe, expect, it } from 'vitest';
import { PLAYGROUND_ENDPOINTS } from '../api';
import { DEFAULT_ENDPOINT_ID } from '../constants';
import { playgroundParamsSchema } from '../schemas';

describe('playgroundParamsSchema', () => {
  it('没有参数时选中默认端点 auth-verify，且不带预选用户', () => {
    expect(DEFAULT_ENDPOINT_ID).toBe('auth-verify');
    expect(playgroundParamsSchema.parse({})).toEqual({ ep: 'auth-verify', user: undefined });
  });

  it('目录里的端点 id 原样保留，并裁掉首尾空格', () => {
    expect(playgroundParamsSchema.parse({ ep: ' session-create ' })).toEqual({
      ep: 'session-create',
      user: undefined,
    });
  });

  it('目录里的每一个端点 id 都能通过校验', () => {
    for (const endpoint of PLAYGROUND_ENDPOINTS) {
      expect(playgroundParamsSchema.parse({ ep: endpoint.id }).ep).toBe(endpoint.id);
    }
  });

  it.each([['no-such-endpoint'], [''], ['   '], [123], [null], [undefined], ['a'.repeat(65)]])(
    '不认识的 ep（%s）回落到默认端点，不报错',
    (ep) => {
      expect(playgroundParamsSchema.parse({ ep }).ep).toBe(DEFAULT_ENDPOINT_ID);
    }
  );

  it('ep 恰好 64 个字符时仍然先交给目录校验', () => {
    expect(playgroundParamsSchema.parse({ ep: 'a'.repeat(64) }).ep).toBe(DEFAULT_ENDPOINT_ID);
  });

  it('user 是正整数时转成数字（地址栏里是字符串）', () => {
    expect(playgroundParamsSchema.parse({ user: '42' }).user).toBe(42);
    expect(playgroundParamsSchema.parse({ user: 7 }).user).toBe(7);
  });

  it.each(['0', '-1', '1.5', 'abc', '', '   '])('user 不是正整数（%s）时回落为 undefined', (user) => {
    expect(playgroundParamsSchema.parse({ user }).user).toBeUndefined();
  });

  it('没有 user 时不带这个键', () => {
    expect(playgroundParamsSchema.parse({ ep: 'session-get' }).user).toBeUndefined();
  });

  it('ep 与 user 同时出现时互不影响', () => {
    expect(playgroundParamsSchema.parse({ ep: 'session-get', user: '42' })).toEqual({
      ep: 'session-get',
      user: 42,
    });
  });
});
