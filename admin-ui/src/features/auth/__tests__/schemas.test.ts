import { describe, expect, it } from 'vitest';
import { loginFormSchema } from '../schemas';

describe('loginFormSchema', () => {
  it('accepts valid input, trims username, and preserves password whitespace', () => {
    expect(loginFormSchema.parse({ username: '  admin ', password: ' secret ' })).toEqual({
      username: 'admin',
      password: ' secret ',
    });
  });

  it('returns Chinese message when username is empty', () => {
    const result = loginFormSchema.safeParse({ username: '   ', password: 'x' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.message).toBe('请输入用户名');
  });

  it('returns Chinese message when username exceeds 50 chars', () => {
    const result = loginFormSchema.safeParse({ username: 'a'.repeat(51), password: 'x' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.message).toBe('用户名不能超过 50 个字符');
  });

  it('returns Chinese message when password is empty', () => {
    const result = loginFormSchema.safeParse({ username: 'admin', password: '' });
    expect(result.success).toBe(false);
    if (!result.success) expect(result.error.issues[0]?.message).toBe('请输入密码');
  });
});
