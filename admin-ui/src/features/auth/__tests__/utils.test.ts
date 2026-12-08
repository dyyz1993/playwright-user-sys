import { describe, expect, it } from 'vitest';
import { homePathFor, safeReturnTo } from '../utils';

describe('safeReturnTo', () => {
  it('allows valid in-app paths with query or hash', () => {
    expect(safeReturnTo('/users?q=a&page=2')).toBe('/users?q=a&page=2');
    expect(safeReturnTo('/dashboard#top')).toBe('/dashboard#top');
  });

  it('rejects external URLs, protocol-relative paths, backslashes, colons, /login, and non-strings', () => {
    const invalid: unknown[] = [
      'https://evil.example',
      '//evil.example/x',
      '/\\evil.example',
      '/users\\evil',
      '/dashboard?t=12:00',
      'javascript:alert(1)',
      '/login',
      '/login?tab=1',
      '',
      null,
      1,
    ];
    for (const val of invalid) {
      expect(safeReturnTo(val)).toBeNull();
    }
  });
});

describe('homePathFor', () => {
  it('routes admin to /dashboard by default or valid returnTo', () => {
    expect(homePathFor({ role: 'admin' }, new URLSearchParams())).toBe('/dashboard');
    expect(homePathFor({ role: 'admin' }, new URLSearchParams('returnTo=/users?user=3'))).toBe('/users?user=3');
    expect(homePathFor({ role: 'admin' }, new URLSearchParams('returnTo=https://evil.example'))).toBe('/dashboard');
  });

  it('routes regular user to /profile unless returnTo is a user-accessible path', () => {
    expect(homePathFor({ role: 'user' }, new URLSearchParams())).toBe('/profile');
    expect(homePathFor({ role: 'user' }, new URLSearchParams('returnTo=/profile'))).toBe('/profile');
    expect(homePathFor({ role: 'user' }, new URLSearchParams('returnTo=/profile?tab=key'))).toBe('/profile?tab=key');
    expect(homePathFor({ role: 'user' }, new URLSearchParams('returnTo=/users'))).toBe('/profile');
    expect(homePathFor({ role: 'user' }, new URLSearchParams('returnTo=/sessions?session=1'))).toBe('/profile');
  });
});
