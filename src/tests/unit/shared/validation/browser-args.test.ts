import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  browserArgsSchema,
  isBrowserArgAllowed,
  rejectDisallowedBrowserArgs,
  MAX_BROWSER_ARGS,
} from '@shared/validation/browser-args.js';

describe('browser-args 白名单', () => {
  it('放行 issue #65 需要的站点隔离参数', () => {
    expect(isBrowserArgAllowed('--site-per-process')).toBe(true);
    expect(isBrowserArgAllowed('--isolate-origins=*')).toBe(true);
    expect(isBrowserArgAllowed('--isolate-origins=https://a.com,https://*.b.com:8443')).toBe(true);
  });

  it('放行带值的开关：lang / features / touch-events / autoplay-policy', () => {
    expect(isBrowserArgAllowed('--lang=zh-CN')).toBe(true);
    expect(isBrowserArgAllowed('--disable-features=IsolateOrigins,site-per-process')).toBe(true);
    expect(isBrowserArgAllowed('--enable-features=NetworkServiceInProcess2:kMax')).toBe(true);
    expect(isBrowserArgAllowed('--touch-events=enabled')).toBe(true);
    expect(isBrowserArgAllowed('--autoplay-policy=no-user-gesture-required')).toBe(true);
    expect(isBrowserArgAllowed('--js-flags=--jitless')).toBe(true);
  });

  it('拒绝能改端口 / 读写宿主路径 / 拉起子进程 / 关沙箱的参数', () => {
    const dangerous = [
      '--remote-debugging-port=9222',
      '--remote-debugging-address=0.0.0.0',
      '--user-data-dir=/app',
      '--user-data-dir',
      '--disk-cache-dir=/tmp/x',
      '--crash-dumps-dir=/tmp',
      '--load-extension=/tmp/ext',
      '--disable-extensions-except=/tmp/ext',
      '--gpu-launcher=/bin/sh -c',
      '--renderer-cmd-prefix=/bin/sh',
      '--browser-subprocess-path=/bin/sh',
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--single-process',
      '--proxy-server=http://evil:3128',
      '--proxy-bypass-list=*',
      '--user-agent=Mozilla/5.0',
      '--allow-file-access-from-files',
      '--remote-allow-origins=*',
    ];
    for (const arg of dangerous) {
      expect(isBrowserArgAllowed(arg), arg).toBe(false);
    }
  });

  it('拒绝带值的开关里塞进来的非法值', () => {
    expect(isBrowserArgAllowed('--isolate-origins=file:///etc/passwd')).toBe(false);
    expect(isBrowserArgAllowed('--isolate-origins=javascript:alert(1)')).toBe(false);
    expect(isBrowserArgAllowed('--lang=zh CN')).toBe(false); // 空格
    expect(isBrowserArgAllowed('--enable-features=A;rm -rf /')).toBe(false);
    expect(isBrowserArgAllowed('--touch-events=on')).toBe(false);
    expect(isBrowserArgAllowed('--site-per-process --no-sandbox')).toBe(false);
  });

  it('拒绝空串、超长参数和未知开关', () => {
    expect(isBrowserArgAllowed('')).toBe(false);
    expect(isBrowserArgAllowed(`--lang=${'a'.repeat(300)}`)).toBe(false);
    expect(isBrowserArgAllowed('--headless=new')).toBe(false); // 由服务端决定，不在白名单
  });

  it('features 列表的 `:参数` 里不再接受分隔符（多出来的 `,` 只能是列表分隔）', () => {
    expect(isBrowserArgAllowed('--enable-features=Feature:a.b,Other')).toBe(true);
    expect(isBrowserArgAllowed('--enable-features=Feature:a:b')).toBe(false);
    // 以前 `b.c` 能被整段塞进前一个 feature 的参数里蒙混过关，现在必须自己是合法的 feature 名
    expect(isBrowserArgAllowed('--enable-features=Feature:a,b.c')).toBe(false);
  });

  it('features 列表的正则不会指数回溯（CodeQL: Inefficient regular expression）', () => {
    // 每一段 `a:a,a` 都有两种切法（参数吞一个名字或两个），旧正则要枚举全部 2^m 种组合才肯报不匹配，
    // 耗时每加两段涨约 4.5 倍；新正则的切法唯一，与长度成正比
    const hostile = `--enable-features=a${',a:a,a'.repeat(25)},a:a,a:`;
    expect(hostile.length).toBeLessThanOrEqual(200); // 在单参数长度上限之内，所以是外部可触达的输入

    const started = performance.now();
    expect(isBrowserArgAllowed(hostile)).toBe(false);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('rejectDisallowedBrowserArgs 只挑出不支持的项', () => {
    expect(rejectDisallowedBrowserArgs(['--site-per-process', '--no-sandbox'])).toEqual(['--no-sandbox']);
    expect(rejectDisallowedBrowserArgs(['--mute-audio'])).toEqual([]);
  });

  it('browserArgsSchema：合法通过，非法项在对应的下标上报错', () => {
    const ok = browserArgsSchema.safeParse(['--site-per-process', '--lang=en']);
    expect(ok.success).toBe(true);

    const bad = browserArgsSchema.safeParse(['--site-per-process', '--no-sandbox', '--gpu-launcher=x']);
    expect(bad.success).toBe(false);
    if (!bad.success) {
      const zodErr = bad.error as z.ZodError;
      expect(zodErr.issues.map((issue) => issue.path[0])).toEqual([1, 2]);
      expect(zodErr.issues[0].message).toContain('--no-sandbox');
    }
  });

  it(`browserArgsSchema：最多 ${MAX_BROWSER_ARGS} 个参数`, () => {
    const tooMany = Array.from({ length: MAX_BROWSER_ARGS + 1 }, () => '--mute-audio');
    expect(browserArgsSchema.safeParse(tooMany).success).toBe(false);
    expect(browserArgsSchema.safeParse(tooMany.slice(0, MAX_BROWSER_ARGS)).success).toBe(true);
  });
});
