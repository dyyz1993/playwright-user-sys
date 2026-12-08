import { afterEach, describe, expect, it, vi } from 'vitest';

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe('toAppPath（BASE_PATH 由构建时注入）', () => {
  it('前缀是 /console/ 时剥掉前缀，得到站内路径', async () => {
    vi.stubEnv('BASE_URL', '/console/');
    const { toAppPath } = await import('@/app/config');
    expect(toAppPath('/console/users')).toBe('/users');
    expect(toAppPath('/console/')).toBe('/');
    // 恰好等于去掉尾斜杠的前缀时，逐字实现返回 '/'（rest 为空串再补上 '/'）
    expect(toAppPath('/console')).toBe('/');
  });

  it('不带前缀的地址原样返回', async () => {
    vi.stubEnv('BASE_URL', '/console/');
    const { toAppPath } = await import('@/app/config');
    expect(toAppPath('/users')).toBe('/users');
  });

  it('前缀是 / 时（开发默认）原样返回', async () => {
    vi.stubEnv('BASE_URL', '/');
    const { toAppPath } = await import('@/app/config');
    expect(toAppPath('/users')).toBe('/users');
    expect(toAppPath('/console/users')).toBe('/console/users');
  });

  it('BASE_PATH 就是注入的值', async () => {
    vi.stubEnv('BASE_URL', '/console/');
    const { BASE_PATH } = await import('@/app/config');
    expect(BASE_PATH).toBe('/console/');
  });
});
