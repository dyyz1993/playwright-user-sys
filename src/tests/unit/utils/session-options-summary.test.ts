import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import type { SessionCreateOptions } from '@shared/types/index.js';

/**
 * 建会话日志脱敏（PR fix/session-log-redact-login-state）：
 *
 * 历史上 `src/services/session.service.ts` 把 `JSON.stringify(options)` 整份打进 info 日志，
 * 内联 storageState 的 cookies（名字 + 值）、cookies / localStorage 记录、proxy 地址（可能带账号密码）
 * 都会落进日志。现在改为只打 `summarizeSessionOptions` 的摘要：低敏字段打值，敏感字段只打
 * 「有没有 + 条数」，绝不还原内容。
 *
 * 本文件里的示例数据全部是假值；IP 用文档专用网段 192.0.2.0/24。
 */

// 动态 import：实现落地前模块不存在，各用例单独失败（先红），不影响本文件其它用例的收集
async function loadSummarize(): Promise<(options: SessionCreateOptions | null | undefined) => string> {
  const mod = (await import('../../../utils/session-options-summary.js')) as {
    summarizeSessionOptions: (options: SessionCreateOptions | null | undefined) => string;
  };
  return mod.summarizeSessionOptions;
}

/** 组出与 session.service 同款的日志行，断言针对真实输出形态 */
async function logLineFor(options: SessionCreateOptions): Promise<string> {
  const summarize = await loadSummarize();
  return `创建会话的选项: ${summarize(options)}`;
}

const FAKE_COOKIE_NAME = 'session_token_do_not_leak';
const FAKE_COOKIE_VALUE = 'v-linux-fake-cookie-value-1234567890';
const FAKE_PROXY = 'http://alice:p%40ssw0rd@192.0.2.7:8080';
const FAKE_USER_AGENT = 'Mozilla/5.0 (X11; Linux x86_64) FakeUA/1.2.3';
const FAKE_STORAGE_PATH = '/srv/machine-data/uploads/fake-state.json';
const FAKE_LS_NAME = 'ls_key_do_not_leak';
const FAKE_LS_VALUE = 'ls-value-do-not-leak';

function fullSensitiveOptions(): SessionCreateOptions {
  return {
    userAgent: FAKE_USER_AGENT,
    proxy: FAKE_PROXY,
    proxyBypass: '192.0.2.0/24,.internal.example',
    cookies: { [FAKE_COOKIE_NAME]: FAKE_COOKIE_VALUE, other_fake: 'v2' },
    localStorage: { [FAKE_LS_NAME]: FAKE_LS_VALUE },
    storageStatePath: FAKE_STORAGE_PATH,
    storageState: {
      cookies: [
        { name: FAKE_COOKIE_NAME, value: FAKE_COOKIE_VALUE, domain: 'example.test', path: '/' },
        { name: 'second_fake', value: 'v3', domain: 'example.test', path: '/' },
      ],
      origins: [{ origin: 'https://example.test', localStorage: [{ name: FAKE_LS_NAME, value: FAKE_LS_VALUE }] }],
    },
    sharedUserData: false,
    viewport: { width: 1280, height: 800 },
    timezone: 'Asia/Shanghai',
    browserArgs: ['--start-maximized'],
  };
}

describe('summarizeSessionOptions 不泄露敏感内容', () => {
  it('日志行不含任何 cookie 的名字和值（顶层 cookies 与 storageState.cookies）', async () => {
    const line = await logLineFor(fullSensitiveOptions());
    expect(line).not.toContain(FAKE_COOKIE_NAME);
    expect(line).not.toContain(FAKE_COOKIE_VALUE);
    expect(line).not.toContain('second_fake');
    expect(line).not.toContain('v3');
  });

  it('日志行不含代理地址（含账号密码的 URL）、proxyBypass、userAgent、storageStatePath 路径', async () => {
    const line = await logLineFor(fullSensitiveOptions());
    expect(line).not.toContain(FAKE_PROXY);
    expect(line).not.toContain('192.0.2.7');
    expect(line).not.toContain('alice');
    expect(line).not.toContain('p%40ssw0rd');
    expect(line).not.toContain('internal.example');
    expect(line).not.toContain(FAKE_USER_AGENT);
    expect(line).not.toContain(FAKE_STORAGE_PATH);
  });

  it('日志行不含 localStorage 的名字和值、storageState.origins 的站点', async () => {
    const line = await logLineFor(fullSensitiveOptions());
    expect(line).not.toContain(FAKE_LS_NAME);
    expect(line).not.toContain(FAKE_LS_VALUE);
    expect(line).not.toContain('example.test');
  });

  it('敏感字段只打存在性和条数，不还原内容', async () => {
    const summarize = await loadSummarize();
    const summary = summarize(fullSensitiveOptions());
    expect(summary).toContain('storageState=有(cookies:2,origins:1)');
    expect(summary).toContain('cookies=有(2 个)');
    expect(summary).toContain('localStorage=有(1 个)');
    expect(summary).toContain('proxy=有');
    expect(summary).toContain('storageStatePath=有');
    expect(summary).toContain('userAgent=有');
    expect(summary).toContain('browserArgs=有(1 个)');
  });

  it('低敏字段原样打值：sharedUserData、viewport、timezone', async () => {
    const summarize = await loadSummarize();
    const summary = summarize(fullSensitiveOptions());
    expect(summary).toContain('sharedUserData=false');
    expect(summary).toContain('viewport=1280x800');
    expect(summary).toContain('timezone=Asia/Shanghai');
  });

  it('空选项与 undefined 返回空摘要，不抛错', async () => {
    const summarize = await loadSummarize();
    expect(summarize({})).toBe('{}');
    expect(summarize(undefined)).toBe('{}');
    expect(summarize(null)).toBe('{}');
  });

  it('未知字段（历史调用方 / 新增字段）只打存在性，不打值', async () => {
    const summarize = await loadSummarize();
    const summary = summarize({ someFutureField: 'secret-tomorrow' } as SessionCreateOptions);
    expect(summary).toContain('someFutureField=有');
    expect(summary).not.toContain('secret-tomorrow');
  });

  it('畸形 storageState（数组 / 字符串 / null）不抛错、不出内容', async () => {
    const summarize = await loadSummarize();
    const weird = {
      storageState: ['not-an-object'],
      cookies: 'not-a-record',
    } as unknown as SessionCreateOptions;
    const summary = summarize(weird);
    expect(summary).not.toContain('not-an-object');
    expect(summary).not.toContain('not-a-record');
    expect(summary).toContain('storageState=有');
    expect(summary).toContain('cookies=有');
  });

  it('WS 直连查询参数形态：width / height 打值，apiKey 占位符不还原，cookies 只打条数', async () => {
    const summarize = await loadSummarize();
    const wsParams = {
      apiKey: '***REDACTED***',
      sessionId: 'affinity-fake-session-uuid',
      width: 1440,
      height: 900,
      proxy: FAKE_PROXY,
      cookies: { [FAKE_COOKIE_NAME]: FAKE_COOKIE_VALUE },
      sharedUserData: true,
      timezone: 'UTC',
    };
    const summary = summarize(wsParams);
    expect(summary).toContain('width=1440');
    expect(summary).toContain('height=900');
    expect(summary).toContain('sharedUserData=true');
    // sessionId 是 uuid、URL 与各处日志里都有，不是凭证：原样打值，让连接首行日志说得出是哪个会话
    expect(summary).toContain('sessionId=affinity-fake-session-uuid');
    expect(summary).not.toContain('sessionId=有');
    // apiKey 只打存在性（占位符字符串本身不能出现在日志里）
    expect(summary).toContain('apiKey=有');
    expect(summary).toContain('cookies=有(1 个)');
    expect(summary).toContain('proxy=有');
    expect(summary).not.toContain(FAKE_COOKIE_NAME);
    expect(summary).not.toContain(FAKE_COOKIE_VALUE);
    expect(summary).not.toContain(FAKE_PROXY);
    expect(summary).not.toContain('REDACTED');
  });

  it('机器端转换后的启动选项形态：与建会话 options 同规则，userDataDir 只打存在性', async () => {
    const summarize = await loadSummarize();
    const launchOptions = {
      storageState: {
        cookies: [{ name: FAKE_COOKIE_NAME, value: FAKE_COOKIE_VALUE, domain: 'example.test', path: '/' }],
      },
      storageStatePath: FAKE_STORAGE_PATH,
      proxy: FAKE_PROXY,
      userDataDir: '/srv/machine-data/user-data/42/shared',
      args: ['--start-maximized'],
      userId: 42,
    };
    const summary = summarize(launchOptions);
    expect(summary).toContain('storageState=有(cookies:1,origins:0)');
    expect(summary).toContain('storageStatePath=有');
    expect(summary).toContain('proxy=有');
    expect(summary).toContain('args=有(1 个)');
    expect(summary).toContain('userDataDir=有');
    expect(summary).toContain('userId=42');
    expect(summary).not.toContain(FAKE_COOKIE_NAME);
    expect(summary).not.toContain(FAKE_PROXY);
    expect(summary).not.toContain(FAKE_STORAGE_PATH);
    expect(summary).not.toContain('user-data/42');
  });
});

describe('session.service 不再整份打印 options（源码扫描）', () => {
  const SERVICE_PATH = path.resolve(__dirname, '../../../services/session.service.ts');

  it('logger 调用里不得出现 JSON.stringify(options)', () => {
    const source = fs.readFileSync(SERVICE_PATH, 'utf-8');
    const offending = source
      .split('\n')
      .map((line, index) => ({ line, index: index + 1 }))
      .filter(({ line }) => /logger\.(info|warn|error|debug)\(.*JSON\.stringify\(options/.test(line));
    expect(offending).toEqual([]);
  });

  it('建会话的选项日志改用 summarizeSessionOptions', () => {
    const source = fs.readFileSync(SERVICE_PATH, 'utf-8');
    expect(source).toContain('summarizeSessionOptions');
  });
});
