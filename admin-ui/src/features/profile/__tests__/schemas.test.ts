import { describe, expect, it } from 'vitest';
import { changePasswordFormSchema, profileFormSchema } from '../schemas';

describe('profileFormSchema', () => {
  it('accepts empty email and empty webhook_url', () => {
    const result = profileFormSchema.safeParse({ email: '', webhook_url: '' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({ email: '', webhook_url: '' });
    }
  });

  it('trims leading and trailing spaces for valid email and webhook_url', () => {
    const result = profileFormSchema.safeParse({
      email: '  zhang@example.com  ',
      webhook_url: '  https://example.com/hook  ',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({
        email: 'zhang@example.com',
        webhook_url: 'https://example.com/hook',
      });
    }
  });

  it('rejects invalid email format', () => {
    const result = profileFormSchema.safeParse({ email: 'bad', webhook_url: '' });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe('邮箱格式不正确');
    }
  });

  it('accepts 254-char email and rejects 255-char email', () => {
    const domain = '@example.com';
    const local254 = 'a'.repeat(254 - domain.length);
    const ok = profileFormSchema.safeParse({ email: `${local254}${domain}`, webhook_url: '' });
    expect(ok.success).toBe(true);

    const local255 = 'a'.repeat(255 - domain.length);
    const bad = profileFormSchema.safeParse({ email: `${local255}${domain}`, webhook_url: '' });
    expect(bad.success).toBe(false);
    if (!bad.success) {
      expect(bad.error.issues[0]?.message).toBe('邮箱最长 254 个字符');
    }
  });

  it('accepts http and https webhook urls', () => {
    expect(profileFormSchema.safeParse({ email: '', webhook_url: 'http://example.com/hook' }).success).toBe(true);
    expect(profileFormSchema.safeParse({ email: '', webhook_url: 'https://example.com/hook' }).success).toBe(true);
  });

  it('rejects ftp, javascript, and overlong webhook urls', () => {
    const ftp = profileFormSchema.safeParse({ email: '', webhook_url: 'ftp://example.com/x' });
    expect(ftp.success).toBe(false);
    if (!ftp.success) {
      expect(ftp.error.issues[0]?.message).toBe('Webhook URL 必须是 http(s) 地址');
    }

    const js = profileFormSchema.safeParse({ email: '', webhook_url: 'javascript:alert(1)' });
    expect(js.success).toBe(false);
    if (!js.success) {
      expect(js.error.issues[0]?.message).toBe('Webhook URL 必须是 http(s) 地址');
    }

    const longUrl = `https://example.com/${'a'.repeat(240)}`;
    expect(longUrl.length).toBeGreaterThan(255);
    const overlong = profileFormSchema.safeParse({ email: '', webhook_url: longUrl });
    expect(overlong.success).toBe(false);
    if (!overlong.success) {
      expect(overlong.error.issues[0]?.message).toBe('Webhook URL 最长 255 个字符');
    }
  });
});

describe('changePasswordFormSchema', () => {
  it('requires current_password', () => {
    const result = changePasswordFormSchema.safeParse({
      current_password: '',
      new_password: 'Password1',
      confirm_password: 'Password1',
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues[0]?.message).toBe('请输入当前密码');
    }
  });

  it('validates new_password length (7 / 8 / 100 / 101) and character classes', () => {
    const tooShort = changePasswordFormSchema.safeParse({
      current_password: 'OldPassword1',
      new_password: 'Pass12a',
      confirm_password: 'Pass12a',
    });
    expect(tooShort.success).toBe(false);
    if (!tooShort.success) {
      expect(tooShort.error.issues[0]?.message).toBe('密码至少 8 个字符');
    }

    const minOk = changePasswordFormSchema.safeParse({
      current_password: 'OldPassword1',
      new_password: 'Pass12ab',
      confirm_password: 'Pass12ab',
    });
    expect(minOk.success).toBe(true);

    const max100 = `Aa1${'b'.repeat(97)}`;
    expect(max100.length).toBe(100);
    expect(
      changePasswordFormSchema.safeParse({
        current_password: 'OldPassword1',
        new_password: max100,
        confirm_password: max100,
      }).success
    ).toBe(true);

    const max101 = `Aa1${'b'.repeat(98)}`;
    expect(max101.length).toBe(101);
    const tooLong = changePasswordFormSchema.safeParse({
      current_password: 'OldPassword1',
      new_password: max101,
      confirm_password: max101,
    });
    expect(tooLong.success).toBe(false);
    if (!tooLong.success) {
      expect(tooLong.error.issues[0]?.message).toBe('密码最多 100 个字符');
    }

    const noUpper = changePasswordFormSchema.safeParse({
      current_password: 'OldPassword1',
      new_password: 'password1',
      confirm_password: 'password1',
    });
    expect(noUpper.success).toBe(false);
    if (!noUpper.success) {
      expect(noUpper.error.issues[0]?.message).toBe('密码必须包含大写字母、小写字母和数字');
    }
  });

  it('reports mismatch error on confirm_password', () => {
    const result = changePasswordFormSchema.safeParse({
      current_password: 'OldPassword1',
      new_password: 'NewPassword1',
      confirm_password: 'DifferentPassword1',
    });
    expect(result.success).toBe(false);
    if (!result.success) {
      const issue = result.error.issues.find((item) => item.path.includes('confirm_password'));
      expect(issue?.message).toBe('两次输入的新密码不一致');
    }
  });
});
