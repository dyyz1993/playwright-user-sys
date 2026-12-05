import { describe, it, expect } from 'vitest';
import * as protoLoader from '@grpc/proto-loader';
import { fileURLToPath } from 'url';
import {
  parseLaunchBrowserRequest,
  resolvePathInsideRoots,
  storageStateFileSchema,
} from '@machine/grpc/launch-request.schema.js';

/**
 * machine 侧 LaunchBrowser 入口的校验与归一。
 * 这里的输入不是手写的对象，而是真的走一遍 proto 序列化 / 反序列化，
 * 保证测到的字段类型和线上到达 machine 的一致（int64 → 字符串、缺省字段带默认值）。
 */
const protoPath = fileURLToPath(new URL('../../../../shared/protos/machine_service.proto', import.meta.url));
// 与 src/machine/grpc/index.ts 的加载参数保持一致
const definition = protoLoader.loadSync(protoPath, {
  keepCase: true,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true,
});
const LaunchBrowserRequest = definition['machine.LaunchBrowserRequest'] as protoLoader.MessageDefinition<
  Record<string, unknown>
>;

function overTheWire(request: Record<string, unknown>): unknown {
  return LaunchBrowserRequest.deserialize(Buffer.from(LaunchBrowserRequest.serialize(request)), LaunchBrowserRequest);
}

describe('parseLaunchBrowserRequest —— 线上类型的归一', () => {
  it('user_id（int64）从字符串 "7" 变成数字 7', () => {
    const parsed = parseLaunchBrowserRequest(overTheWire({ session_id: 's-1', user_id: 7 }));
    expect(parsed.userId).toBe(7);
    expect(parsed.sessionId).toBe('s-1');
  });

  it('user_id 缺省时的 "0" 归一成 undefined（不能当成 userId=0 去推导目录）', () => {
    const parsed = parseLaunchBrowserRequest(overTheWire({ session_id: 's-1' }));
    expect(parsed.userId).toBeUndefined();
    expect(parsed.options).toEqual({});
  });

  it('cookie 的 expires 从字符串变回数字；-1 / 0 表示会话 cookie，归一成不带 expires', () => {
    const parsed = parseLaunchBrowserRequest(
      overTheWire({
        session_id: 's-1',
        options: {
          storage_state: {
            cookies: [
              {
                name: 'a',
                value: 'b',
                domain: 'example.com',
                path: '/',
                expires: 1767225600,
                http_only: true,
                secure: true,
                same_site: 'Lax',
              },
              { name: 'c', value: 'd', domain: 'example.com', path: '/', expires: -1 },
              { name: 'e', value: 'f', domain: 'example.com', path: '/' },
            ],
          },
        },
      })
    );
    const cookies = parsed.options.storageState?.cookies ?? [];
    expect(cookies).toHaveLength(3);
    expect(cookies[0]).toEqual({
      name: 'a',
      value: 'b',
      domain: 'example.com',
      path: '/',
      expires: 1767225600,
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
    });
    expect(cookies[0].expires).toBeTypeOf('number');
    expect(cookies[1].expires).toBeUndefined();
    expect(cookies[2].expires).toBeUndefined();
  });

  it('same_site 的大小写与 no_restriction 写法都归一成 CDP 认的取值；空串归一成 undefined', () => {
    const parsed = parseLaunchBrowserRequest(
      overTheWire({
        session_id: 's-1',
        options: {
          storage_state: {
            cookies: [
              { name: 'a', value: 'b', domain: 'example.com', path: '/', same_site: 'strict' },
              { name: 'c', value: 'd', domain: 'example.com', path: '/', same_site: 'no_restriction' },
              { name: 'e', value: 'f', domain: 'example.com', path: '/' },
            ],
          },
        },
      })
    );
    const cookies = parsed.options.storageState?.cookies ?? [];
    expect(cookies.map((cookie) => cookie.sameSite)).toEqual(['Strict', 'None', undefined]);
  });

  it('缺省字段的默认值（"" / false / null / []）全部归一成 undefined', () => {
    const parsed = parseLaunchBrowserRequest(overTheWire({ session_id: 's-1', user_id: 3, options: {} }));
    expect(parsed.options).toEqual({});
  });

  it('带值的选项原样带出来', () => {
    const parsed = parseLaunchBrowserRequest(
      overTheWire({
        session_id: 's-1',
        user_id: '9',
        options: {
          user_agent: 'UA/1.0',
          proxy: 'http://proxy:3128',
          proxy_bypass: 'localhost,127.0.0.1',
          viewport: { width: 1280, height: 720 },
          args: ['--site-per-process'],
          timezone: 'Asia/Shanghai',
          shared_user_data: true,
          storage_state_path: '/tmp/state.json',
          storage_state: { origins: [{ origin: 'https://example.com', localStorage: [{ name: 'k', value: 'v' }] }] },
        },
      })
    );
    expect(parsed).toEqual({
      sessionId: 's-1',
      userId: 9,
      options: {
        userAgent: 'UA/1.0',
        proxy: 'http://proxy:3128',
        viewport: { width: 1280, height: 720 },
        args: ['--site-per-process'],
        storageStatePath: '/tmp/state.json',
        storageState: {
          cookies: [],
          origins: [{ origin: 'https://example.com', localStorage: [{ name: 'k', value: 'v' }] }],
        },
        sharedUserData: true,
        timezone: 'Asia/Shanghai',
        proxyBypass: 'localhost,127.0.0.1',
      },
    });
  });
});

describe('parseLaunchBrowserRequest —— 拒绝危险/非法输入', () => {
  it('忽略 user_data_dir：调用方指定的目录不会进入启动选项（关闭会话时会对它递归删除）', () => {
    const parsed = parseLaunchBrowserRequest(overTheWire({ session_id: 's-1', options: { user_data_dir: '/app' } }));
    expect(parsed.options).not.toHaveProperty('userDataDir');
  });

  it.each(['../../../app', 'a/b', 'a b', '', 'x'.repeat(129)])('拒绝不安全的 session_id %p', (sessionId) => {
    expect(() => parseLaunchBrowserRequest({ session_id: sessionId })).toThrow();
  });

  it.each([['--remote-debugging-port=9222'], ['--user-data-dir=/app'], ['--no-sandbox'], ['--gpu-launcher=/bin/sh']])(
    '拒绝白名单外的启动参数 %s',
    (arg) => {
      expect(() => parseLaunchBrowserRequest(overTheWire({ session_id: 's-1', options: { args: [arg] } }))).toThrow(
        '不支持的浏览器启动参数'
      );
    }
  );

  it('拒绝非法时区、离谱视口和非 http(s) 的 origin', () => {
    expect(() => parseLaunchBrowserRequest({ session_id: 's', options: { timezone: 'Mars/Olympus' } })).toThrow(
      '无效的时区'
    );
    expect(() =>
      parseLaunchBrowserRequest({ session_id: 's', options: { viewport: { width: 0, height: 720 } } })
    ).toThrow();
    expect(() =>
      parseLaunchBrowserRequest({ session_id: 's', options: { viewport: { width: 99999, height: 720 } } })
    ).toThrow();
    expect(() =>
      parseLaunchBrowserRequest({
        session_id: 's',
        options: { storage_state: { origins: [{ origin: 'file:///etc/passwd', localStorage: [] }] } },
      })
    ).toThrow('http(s)');
    expect(() =>
      parseLaunchBrowserRequest({
        session_id: 's',
        options: { storage_state: { cookies: [{ name: '', value: '', domain: 'd', path: '/' }] } },
      })
    ).toThrow();
  });
});

describe('resolvePathInsideRoots', () => {
  it('根目录内的路径返回解析后的绝对路径', () => {
    expect(resolvePathInsideRoots('/data/states/a.json', ['/data'])).toBe('/data/states/a.json');
    expect(resolvePathInsideRoots('/data/../data/./a.json', ['/data'])).toBe('/data/a.json');
    expect(resolvePathInsideRoots('/data', ['/data'])).toBe('/data');
  });

  it('越界、借用 .. 逃逸、以及前缀相似的兄弟目录一律返回 null', () => {
    expect(resolvePathInsideRoots('/etc/passwd', ['/data'])).toBeNull();
    expect(resolvePathInsideRoots('/data/../etc/passwd', ['/data'])).toBeNull();
    expect(resolvePathInsideRoots('/database/x', ['/data'])).toBeNull();
  });

  it('多个根目录任一命中即可', () => {
    expect(resolvePathInsideRoots('/tmp/state.json', ['/data', '/tmp'])).toBe('/tmp/state.json');
  });
});

describe('storageStateFileSchema（storageStatePath 指向的文件内容）', () => {
  it('接受 Playwright 导出格式，-1 的会话 cookie 不带 expires，多余字段被丢掉', () => {
    const parsed = storageStateFileSchema.parse({
      cookies: [
        {
          name: 'sid',
          value: 'abc',
          domain: '.example.com',
          path: '/',
          expires: -1,
          httpOnly: true,
          secure: true,
          sameSite: 'Lax',
          priority: 'Medium',
        },
        {
          name: 'persist',
          value: 'x',
          domain: '.example.com',
          path: '/',
          expires: 1767225600.5,
          sameSite: 'no_restriction',
        },
      ],
      origins: [{ origin: 'https://example.com', localStorage: [{ name: 'theme', value: 'dark' }] }],
    });
    expect(parsed.cookies?.[0]).toEqual({
      name: 'sid',
      value: 'abc',
      domain: '.example.com',
      path: '/',
      expires: undefined,
      httpOnly: true,
      secure: true,
      sameSite: 'Lax',
    });
    expect(parsed.cookies?.[1].expires).toBe(1767225600.5);
    expect(parsed.cookies?.[1].sameSite).toBe('None');
    expect(parsed.origins?.[0].localStorage).toEqual([{ name: 'theme', value: 'dark' }]);
  });

  it('拒绝缺字段 / 非法 sameSite / 非 http(s) origin 的文件内容', () => {
    expect(storageStateFileSchema.safeParse({ cookies: [{ name: 'a' }] }).success).toBe(false);
    expect(
      storageStateFileSchema.safeParse({
        cookies: [{ name: 'a', value: 'b', domain: 'd', path: '/', sameSite: 'Bogus' }],
      }).success
    ).toBe(false);
    expect(
      storageStateFileSchema.safeParse({ origins: [{ origin: 'javascript:alert(1)', localStorage: [] }] }).success
    ).toBe(false);
  });
});
