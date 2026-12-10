/**
 * 远程浏览器后端配置加载（PR-1）单元测试。
 * 覆盖：好/坏 JSON、重复 name、非法 kind、maxConcurrent < 1、kind 缺必填字段、
 * 未配置 env / 文件不存在 = 功能关闭、凭据 env 缺失 → provider 跳过且密钥值不进任何日志。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

import {
  parseRemoteBrowsersConfigJson,
  getRemoteBrowserRuntime,
  resetRemoteBrowserRuntimeForTests,
} from '../../../../machine/remote-browser/config.js';

const GOOD_JSON = JSON.stringify({
  providers: [
    { name: 'cf', kind: 'cloudflare', accountIdEnv: 'CF_ACCOUNT', apiTokenEnv: 'CF_TOKEN', maxConcurrent: 3 },
    { name: 'manual', kind: 'static-ws', wsEndpointEnv: 'TEST_WS', maxConcurrent: 1 },
  ],
});

function allLogText(): string {
  return JSON.stringify([
    mockLogger.info.mock.calls,
    mockLogger.warn.mock.calls,
    mockLogger.error.mock.calls,
    mockLogger.debug.mock.calls,
  ]);
}

let tmpDir: string;
let configPath: string;
const prevEnv = process.env.REMOTE_BROWSERS_CONFIG;
const prevCfAccount = process.env.CF_ACCOUNT;
const prevCfToken = process.env.CF_TOKEN;
const prevTestWs = process.env.TEST_WS;

beforeEach(() => {
  vi.clearAllMocks();
  resetRemoteBrowserRuntimeForTests();
  tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pus-remote-cfg-'));
  configPath = path.join(tmpDir, 'remote-browsers.json');
});

afterEach(() => {
  fs.rmSync(tmpDir, { recursive: true, force: true });
  resetRemoteBrowserRuntimeForTests();
  if (prevEnv === undefined) delete process.env.REMOTE_BROWSERS_CONFIG;
  else process.env.REMOTE_BROWSERS_CONFIG = prevEnv;
  if (prevCfAccount === undefined) delete process.env.CF_ACCOUNT;
  else process.env.CF_ACCOUNT = prevCfAccount;
  if (prevCfToken === undefined) delete process.env.CF_TOKEN;
  else process.env.CF_TOKEN = prevCfToken;
  if (prevTestWs === undefined) delete process.env.TEST_WS;
  else process.env.TEST_WS = prevTestWs;
});

describe('parseRemoteBrowsersConfigJson', () => {
  it('合法配置解析通过，两个 kind 都收下', () => {
    const config = parseRemoteBrowsersConfigJson(GOOD_JSON);
    expect(config.providers).toHaveLength(2);
    expect(config.providers[0]).toMatchObject({ name: 'cf', kind: 'cloudflare', maxConcurrent: 3 });
    expect(config.providers[1]).toMatchObject({ name: 'manual', kind: 'static-ws', maxConcurrent: 1 });
  });

  it('坏 JSON：抛人话错误（带「不是合法 JSON」）', () => {
    expect(() => parseRemoteBrowsersConfigJson('{providers: [')).toThrow(/不是合法 JSON/);
  });

  it('重复 name：报错并带名字', () => {
    const dup = JSON.stringify({
      providers: [
        { name: 'a', kind: 'static-ws', wsEndpointEnv: 'X', maxConcurrent: 1 },
        { name: 'a', kind: 'static-ws', wsEndpointEnv: 'X', maxConcurrent: 1 },
      ],
    });
    expect(() => parseRemoteBrowsersConfigJson(dup)).toThrow(/name 重复.*a/);
  });

  it('非法 kind：报错', () => {
    const bad = JSON.stringify({ providers: [{ name: 'a', kind: 'what', maxConcurrent: 1 }] });
    expect(() => parseRemoteBrowsersConfigJson(bad)).toThrow(/远程浏览器配置无效/);
  });

  it('maxConcurrent < 1：报错', () => {
    const bad = JSON.stringify({
      providers: [{ name: 'a', kind: 'static-ws', wsEndpointEnv: 'X', maxConcurrent: 0 }],
    });
    expect(() => parseRemoteBrowsersConfigJson(bad)).toThrow(/maxConcurrent 必须 >= 1/);
  });

  it('cloudflare 缺 accountIdEnv / apiTokenEnv、static-ws 缺 wsEndpointEnv：报错', () => {
    const badCf = JSON.stringify({ providers: [{ name: 'a', kind: 'cloudflare', maxConcurrent: 1 }] });
    expect(() => parseRemoteBrowsersConfigJson(badCf)).toThrow(/accountIdEnv/);
    expect(() => parseRemoteBrowsersConfigJson(badCf)).toThrow(/apiTokenEnv/);
    const badStatic = JSON.stringify({ providers: [{ name: 'b', kind: 'static-ws', maxConcurrent: 1 }] });
    expect(() => parseRemoteBrowsersConfigJson(badStatic)).toThrow(/wsEndpointEnv/);
  });

  it('providers 为空：报错', () => {
    expect(() => parseRemoteBrowsersConfigJson(JSON.stringify({ providers: [] }))).toThrow(/providers 不能为空/);
  });
});

describe('getRemoteBrowserRuntime（env + 文件）', () => {
  it('env 未设置 = 功能完全关闭，返回 null', () => {
    delete process.env.REMOTE_BROWSERS_CONFIG;
    expect(getRemoteBrowserRuntime()).toBeNull();
  });

  it('文件不存在 = 功能完全关闭，返回 null', () => {
    process.env.REMOTE_BROWSERS_CONFIG = path.join(tmpDir, 'no-such-file.json');
    expect(getRemoteBrowserRuntime()).toBeNull();
    expect(mockLogger.info.mock.calls.some((call) => String(call[0]).includes('保持关闭'))).toBe(true);
  });

  it('坏配置：抛人话错误（启动期校验靠它失败）', () => {
    fs.writeFileSync(configPath, 'not-json', 'utf-8');
    process.env.REMOTE_BROWSERS_CONFIG = configPath;
    expect(() => getRemoteBrowserRuntime()).toThrow(/不是合法 JSON/);
  });

  it('凭据齐全：构建出两个 provider，摘要带名字和 kind、不带任何密钥值', () => {
    fs.writeFileSync(configPath, GOOD_JSON, 'utf-8');
    process.env.REMOTE_BROWSERS_CONFIG = configPath;
    process.env.CF_ACCOUNT = 'acct-123';
    process.env.CF_TOKEN = 'SECRET-TOKEN-VALUE';
    process.env.TEST_WS = 'ws://127.0.0.1:9222/devtools/browser/x';

    const runtime = getRemoteBrowserRuntime();
    expect(runtime).not.toBeNull();
    expect(runtime!.providers).toHaveLength(2);
    expect(runtime!.providers[0].kind).toBe('cloudflare');
    expect(runtime!.providers[1].kind).toBe('static-ws');
    expect(runtime!.summary()).toContain('cf(cloudflare');
    expect(runtime!.summary()).toContain('manual(static-ws');
    expect(runtime!.findProvider('manual')).toBeDefined();
    expect(runtime!.findProvider('nope')).toBeUndefined();
    // 密钥值绝不进日志
    expect(allLogText()).not.toContain('SECRET-TOKEN-VALUE');
    expect(allLogText()).not.toContain('acct-123');
  });

  it('凭据 env 缺失：该 provider 跳过并 warn（只打环境变量名，不打值）；全缺 = 功能关闭', () => {
    fs.writeFileSync(configPath, GOOD_JSON, 'utf-8');
    process.env.REMOTE_BROWSERS_CONFIG = configPath;
    process.env.TEST_WS = 'ws://127.0.0.1:9222/devtools/browser/x';
    delete process.env.CF_ACCOUNT;
    delete process.env.CF_TOKEN;

    const runtime = getRemoteBrowserRuntime();
    expect(runtime).not.toBeNull();
    expect(runtime!.providers).toHaveLength(1);
    expect(runtime!.providers[0].kind).toBe('static-ws');
    const warnText = JSON.stringify(mockLogger.warn.mock.calls);
    expect(warnText).toContain('CF_ACCOUNT');
    expect(warnText).not.toContain('SECRET');

    // 全缺：没有可用 provider → 关闭
    resetRemoteBrowserRuntimeForTests();
    vi.clearAllMocks();
    delete process.env.TEST_WS;
    expect(getRemoteBrowserRuntime()).toBeNull();
    expect(JSON.stringify(mockLogger.warn.mock.calls)).toContain('没有可用的 provider');
  });

  it('单例缓存：第二次调用不重建（providers 是同一份）', () => {
    fs.writeFileSync(configPath, GOOD_JSON, 'utf-8');
    process.env.REMOTE_BROWSERS_CONFIG = configPath;
    process.env.CF_ACCOUNT = 'a';
    process.env.CF_TOKEN = 't';
    process.env.TEST_WS = 'ws://x';
    const first = getRemoteBrowserRuntime();
    const second = getRemoteBrowserRuntime();
    expect(second).toBe(first);
  });
});

describe('PR-3 新 kind（kernel / browserbase / hyperbrowser / browserless）', () => {
  const NEW_ENV_KEYS = ['KERNEL_KEY', 'BB_KEY', 'HB_KEY', 'BL_KEY', 'BL_HOST'];
  const prevValues: Record<string, string | undefined> = {};

  beforeEach(() => {
    for (const key of NEW_ENV_KEYS) {
      prevValues[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of NEW_ENV_KEYS) {
      if (prevValues[key] === undefined) delete process.env[key];
      else process.env[key] = prevValues[key];
    }
  });

  const FOUR_KINDS_JSON = JSON.stringify({
    providers: [
      { name: 'k', kind: 'kernel', apiKeyEnv: 'KERNEL_KEY', maxConcurrent: 5, keepAliveMs: 60000 },
      { name: 'bb', kind: 'browserbase', apiKeyEnv: 'BB_KEY', maxConcurrent: 3, region: 'ap-southeast-1' },
      { name: 'hb', kind: 'hyperbrowser', apiKeyEnv: 'HB_KEY', maxConcurrent: 2 },
      { name: 'bl', kind: 'browserless', apiKeyEnv: 'BL_KEY', maxConcurrent: 2, wsBaseUrlEnv: 'BL_HOST' },
    ],
  });

  it('四种 kind 全配置 + env 齐全：都构建出来，kind / name / 摘要对得上', () => {
    fs.writeFileSync(configPath, FOUR_KINDS_JSON, 'utf-8');
    process.env.REMOTE_BROWSERS_CONFIG = configPath;
    process.env.KERNEL_KEY = 'fake-kernel-key';
    process.env.BB_KEY = 'fake-bb-key';
    process.env.HB_KEY = 'fake-hb-key';
    process.env.BL_KEY = 'fake-bl-key';
    process.env.BL_HOST = 'production-sfo.browserless.io';

    const runtime = getRemoteBrowserRuntime();
    expect(runtime).not.toBeNull();
    expect(runtime!.providers.map((provider) => provider.kind)).toEqual([
      'kernel',
      'browserbase',
      'hyperbrowser',
      'browserless',
    ]);
    expect(runtime!.findProvider('bl')).toBeDefined();
    expect(runtime!.summary()).toContain('k(kernel');
    // 密钥值绝不进日志
    expect(allLogText()).not.toContain('fake-kernel-key');
    expect(allLogText()).not.toContain('fake-bb-key');
    expect(allLogText()).not.toContain('fake-bl-key');
  });

  it('缺 apiKeyEnv / apiTokenEnv：解析期就报错（四种 kind 各来一遍）', () => {
    for (const kind of ['kernel', 'browserbase', 'hyperbrowser', 'browserless']) {
      const bad = JSON.stringify({ providers: [{ name: 'a', kind, maxConcurrent: 1 }] });
      expect(() => parseRemoteBrowsersConfigJson(bad)).toThrow(new RegExp(`kind=${kind} 需要 apiKeyEnv`));
    }
  });

  it('apiKeyEnv 与 apiTokenEnv 等价：kernel 只配 apiTokenEnv 也能构建', () => {
    const aliased = JSON.stringify({
      providers: [{ name: 'k', kind: 'kernel', apiTokenEnv: 'KERNEL_KEY', maxConcurrent: 1 }],
    });
    fs.writeFileSync(configPath, aliased, 'utf-8');
    process.env.REMOTE_BROWSERS_CONFIG = configPath;
    process.env.KERNEL_KEY = 'fake-kernel-key';
    const runtime = getRemoteBrowserRuntime();
    expect(runtime!.providers).toHaveLength(1);
    expect(runtime!.providers[0].kind).toBe('kernel');
  });

  it('maxSessionSeconds 显式配置原样保留（不按 kind 夹取），不填留空（默认值按 kind 在构建时决定）', () => {
    const config = parseRemoteBrowsersConfigJson(FOUR_KINDS_JSON);
    expect(config.providers.every((provider) => provider.maxSessionSeconds === undefined)).toBe(true);
    const custom = parseRemoteBrowsersConfigJson(
      JSON.stringify({
        providers: [{ name: 'bb', kind: 'browserbase', apiKeyEnv: 'BB_KEY', maxConcurrent: 1, maxSessionSeconds: 900 }],
      })
    );
    expect(custom.providers[0].maxSessionSeconds).toBe(900);
  });

  it('maxSessionSeconds 不填时按 kind 给默认：browserless 120（免费档单会话上限），其它 kind 600', () => {
    fs.writeFileSync(configPath, FOUR_KINDS_JSON, 'utf-8');
    process.env.REMOTE_BROWSERS_CONFIG = configPath;
    process.env.KERNEL_KEY = 'fake-kernel-key';
    process.env.BB_KEY = 'fake-bb-key';
    process.env.HB_KEY = 'fake-hb-key';
    process.env.BL_KEY = 'fake-bl-key';
    process.env.BL_HOST = 'production-sfo.browserless.io';

    const runtime = getRemoteBrowserRuntime();
    expect(runtime).not.toBeNull();
    // browserless 免费档单会话最长 120 秒（超过服务端在握手阶段拒绝 HTTP 400）
    const bl = runtime!.findProvider('bl') as unknown as { maxSessionSeconds: number };
    expect(bl.maxSessionSeconds).toBe(120);
    const bb = runtime!.findProvider('bb') as unknown as { maxSessionSeconds: number };
    expect(bb.maxSessionSeconds).toBe(600);
    const hb = runtime!.findProvider('hb') as unknown as { maxSessionSeconds: number };
    expect(hb.maxSessionSeconds).toBe(600);
  });

  it('凭据 env 缺失：该 provider 跳过并 warn（只打环境变量名）；全缺 = 功能关闭', () => {
    fs.writeFileSync(configPath, FOUR_KINDS_JSON, 'utf-8');
    process.env.REMOTE_BROWSERS_CONFIG = configPath;
    process.env.KERNEL_KEY = 'fake-kernel-key';

    const runtime = getRemoteBrowserRuntime();
    expect(runtime).not.toBeNull();
    expect(runtime!.providers).toHaveLength(1);
    expect(runtime!.providers[0].kind).toBe('kernel');
    const warnText = JSON.stringify(mockLogger.warn.mock.calls);
    expect(warnText).toContain('BB_KEY');
    expect(warnText).not.toContain('fake-bb-key');

    // 全缺：没有可用 provider → 关闭
    resetRemoteBrowserRuntimeForTests();
    vi.clearAllMocks();
    delete process.env.KERNEL_KEY;
    expect(getRemoteBrowserRuntime()).toBeNull();
    expect(JSON.stringify(mockLogger.warn.mock.calls)).toContain('没有可用的 provider');
  });

  it('browserless 的 wsBaseUrlEnv 指向的环境变量缺失：跳过（不悄悄回落默认主机）', () => {
    const onlyBl = JSON.stringify({
      providers: [{ name: 'bl', kind: 'browserless', apiKeyEnv: 'BL_KEY', maxConcurrent: 1, wsBaseUrlEnv: 'BL_HOST' }],
    });
    fs.writeFileSync(configPath, onlyBl, 'utf-8');
    process.env.REMOTE_BROWSERS_CONFIG = configPath;
    process.env.BL_KEY = 'fake-bl-key';
    delete process.env.BL_HOST;

    const runtime = getRemoteBrowserRuntime();
    expect(runtime).toBeNull();
    expect(JSON.stringify(mockLogger.warn.mock.calls)).toContain('BL_HOST');
  });
});
