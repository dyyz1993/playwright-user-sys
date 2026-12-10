import { describe, it, expect } from 'vitest';
import os from 'os';
import path from 'path';
import { machineEnvSchema, parseMachineEnv } from '../../../machine/config.js';

/**
 * Machine 环境变量 schema（src/machine/config.ts）
 * 每个变量三组用例：合法值 / 非法值 / 缺省值。
 */

const portVars = ['MACHINE_GRPC_PORT', 'PROXY_PORT', 'MACHINE_HEALTH_PORT'] as const;
const timeoutVars = [
  'MAX_SESSIONS',
  'SESSION_TIMEOUT',
  'HEARTBEAT_INTERVAL',
  'DISCONNECTION_TIMEOUT',
  'ACTIVITY_REPORT_INTERVAL',
  'SESSION_IDLE_RECLAIM_MIN_MS',
] as const;
/** 允许 0（= 关闭该功能）的超时类变量：目前只有 SESSION_ACTIVITY_TIMEOUT（0 = 关闭空闲回收，#99） */
const timeoutVarsAllowZero = ['SESSION_ACTIVITY_TIMEOUT'] as const;

describe('machine env schema: 缺省值', () => {
  it('与改造前的手工兜底一致', () => {
    expect(parseMachineEnv({})).toEqual({
      MACHINE_GRPC_PORT: 50052,
      PROXY_PORT: 8082,
      MACHINE_HEALTH_PORT: 9100,
      MACHINE_HEALTH_HOST: '0.0.0.0',
      MAX_SESSIONS: 10,
      // 机器端接入超时默认 5 分钟，与管理端 SESSION_CONNECT_TIMEOUT_MS 对齐（#70）
      SESSION_TIMEOUT: 300000,
      HEARTBEAT_INTERVAL: 30000,
      DISCONNECTION_TIMEOUT: 10000,
      ACTIVITY_REPORT_INTERVAL: 3000,
      // 2026-12 之前这个变量不生效，默认值直接取部署配置一直在用的 30 分钟（#99）
      SESSION_ACTIVITY_TIMEOUT: 1800000,
      SESSION_IDLE_RECLAIM_MIN_MS: 300000,
      // 远程浏览器会话（PR-1）的保活 ping 间隔，默认 45 秒
      REMOTE_KEEPALIVE_PING_MS: 45000,
      // 云端会话截图的 WebP 质量（PR-4），默认 50
      REMOTE_SCREENSHOT_QUALITY: 50,
      DATA_DIR: expect.stringMatching(/data$/),
      USER_DATA_DIR: undefined,
      MACHINE_ID: undefined,
      MACHINE_NAME: undefined,
      MANAGER_HOST: 'localhost:50051',
      CHROME_PATH: undefined,
      MACHINE_IP: undefined,
      MACHINE_CPU_USAGE_BASIS: 'own',
      // ---- B-09 存储 / 清理 ----
      SHARED_CLEANUP_ON_CLOSE: 'true',
      ORPHAN_USERDATA_MAX_AGE_HOURS: 6,
      SHARED_CLEANUP_AGE_DAYS: 30,
    });
  });

  describe('B-09 存储 / 清理三个环境变量', () => {
    it('SHARED_CLEANUP_ON_CLOSE：默认开启；只认字面量 true / false；空字符串按未设置处理', () => {
      expect(parseMachineEnv({}).SHARED_CLEANUP_ON_CLOSE).toBe('true');
      expect(parseMachineEnv({ SHARED_CLEANUP_ON_CLOSE: '' }).SHARED_CLEANUP_ON_CLOSE).toBe('true');
      expect(parseMachineEnv({ SHARED_CLEANUP_ON_CLOSE: 'true' }).SHARED_CLEANUP_ON_CLOSE).toBe('true');
      expect(parseMachineEnv({ SHARED_CLEANUP_ON_CLOSE: 'false' }).SHARED_CLEANUP_ON_CLOSE).toBe('false');
      for (const value of ['FALSE', '0', '1', 'off']) {
        expect(() => parseMachineEnv({ SHARED_CLEANUP_ON_CLOSE: value })).toThrow(/SHARED_CLEANUP_ON_CLOSE/);
      }
    });

    it('ORPHAN_USERDATA_MAX_AGE_HOURS：不设默认 6，设了按设置值，负数 / 非法值报错', () => {
      expect(parseMachineEnv({}).ORPHAN_USERDATA_MAX_AGE_HOURS).toBe(6);
      expect(parseMachineEnv({ ORPHAN_USERDATA_MAX_AGE_HOURS: '' }).ORPHAN_USERDATA_MAX_AGE_HOURS).toBe(6);
      expect(parseMachineEnv({ ORPHAN_USERDATA_MAX_AGE_HOURS: '12' }).ORPHAN_USERDATA_MAX_AGE_HOURS).toBe(12);
      for (const value of ['-1', '0', 'abc', '8761']) {
        expect(machineEnvSchema.safeParse({ ORPHAN_USERDATA_MAX_AGE_HOURS: value }).success, value).toBe(false);
      }
    });

    it('SHARED_CLEANUP_AGE_DAYS：不设默认 30，设了按设置值，负数 / 非法值报错', () => {
      expect(parseMachineEnv({}).SHARED_CLEANUP_AGE_DAYS).toBe(30);
      expect(parseMachineEnv({ SHARED_CLEANUP_AGE_DAYS: '' }).SHARED_CLEANUP_AGE_DAYS).toBe(30);
      expect(parseMachineEnv({ SHARED_CLEANUP_AGE_DAYS: '90' }).SHARED_CLEANUP_AGE_DAYS).toBe(90);
      for (const value of ['-1', '0', 'abc', '3651']) {
        expect(machineEnvSchema.safeParse({ SHARED_CLEANUP_AGE_DAYS: value }).success, value).toBe(false);
      }
    });
  });

  describe('REMOTE_KEEPALIVE_PING_MS（PR-1 远程浏览器会话保活间隔）', () => {
    it('不设默认 45000，设了按设置值，0 / 负数 / 非法值报错', () => {
      expect(parseMachineEnv({}).REMOTE_KEEPALIVE_PING_MS).toBe(45000);
      expect(parseMachineEnv({ REMOTE_KEEPALIVE_PING_MS: '' }).REMOTE_KEEPALIVE_PING_MS).toBe(45000);
      expect(parseMachineEnv({ REMOTE_KEEPALIVE_PING_MS: '30000' }).REMOTE_KEEPALIVE_PING_MS).toBe(30000);
      for (const value of ['-1', '0', 'abc']) {
        expect(machineEnvSchema.safeParse({ REMOTE_KEEPALIVE_PING_MS: value }).success, value).toBe(false);
      }
    });
  });

  describe('REMOTE_SCREENSHOT_QUALITY（PR-4 云端会话截图的 WebP 质量）', () => {
    it('不设默认 50，空字符串按未设置，设了按设置值', () => {
      expect(parseMachineEnv({}).REMOTE_SCREENSHOT_QUALITY).toBe(50);
      expect(parseMachineEnv({ REMOTE_SCREENSHOT_QUALITY: '' }).REMOTE_SCREENSHOT_QUALITY).toBe(50);
      expect(parseMachineEnv({ REMOTE_SCREENSHOT_QUALITY: '65' }).REMOTE_SCREENSHOT_QUALITY).toBe(65);
    });

    it('拒绝 0 / 101 / 小数 / 非数字', () => {
      for (const value of ['0', '101', '50.5', 'abc']) {
        expect(machineEnvSchema.safeParse({ REMOTE_SCREENSHOT_QUALITY: value }).success, value).toBe(false);
      }
    });
  });

  describe('MACHINE_CPU_USAGE_BASIS（心跳 CPU 读数口径，issue #119）', () => {
    it('默认 own；未设置 / 空字符串 / 纯空白都是 own', () => {
      expect(parseMachineEnv({}).MACHINE_CPU_USAGE_BASIS).toBe('own');
      expect(parseMachineEnv({ MACHINE_CPU_USAGE_BASIS: '' }).MACHINE_CPU_USAGE_BASIS).toBe('own');
      expect(parseMachineEnv({ MACHINE_CPU_USAGE_BASIS: '   ' }).MACHINE_CPU_USAGE_BASIS).toBe('own');
    });

    it('接受 own / host / max', () => {
      for (const value of ['own', 'host', 'max']) {
        expect(parseMachineEnv({ MACHINE_CPU_USAGE_BASIS: value }).MACHINE_CPU_USAGE_BASIS, value).toBe(value);
      }
    });

    it('其它值启动时报错', () => {
      for (const value of ['average', 'OWN', 'container']) {
        expect(() => parseMachineEnv({ MACHINE_CPU_USAGE_BASIS: value })).toThrow(/MACHINE_CPU_USAGE_BASIS/);
      }
    });
  });

  it('HTTP_PORT 声明已删除：machine 进程没有 HTTP 监听端口，健康检查走 MACHINE_HEALTH_PORT', () => {
    const result = machineEnvSchema.safeParse({ HTTP_PORT: 'abc' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect('HTTP_PORT' in result.data).toBe(false);
    }
  });
});

describe('machine env schema: 端口类变量', () => {
  it.each(portVars)('%s 接受 1..65535', (name) => {
    for (const value of ['1', '9100', '65535']) {
      const result = machineEnvSchema.safeParse({ [name]: value });
      expect(result.success, `${name}=${value}`).toBe(true);
      if (result.success) {
        expect(result.data[name]).toBe(Number(value));
      }
    }
  });

  it.each(portVars)('%s 拒绝 0 / 70000 / abc / 小数', (name) => {
    for (const value of ['0', '70000', '-1', 'abc', '80.5']) {
      expect(machineEnvSchema.safeParse({ [name]: value }).success, `${name}=${value}`).toBe(false);
    }
    expect(() => parseMachineEnv({ [name]: 'abc' })).toThrow(/Machine config validation failed/);
  });

  it('已知坏样本：MACHINE_HEALTH_PORT=abc 以前 parseInt 得到 NaN 并传给 http.listen，现在报错', () => {
    expect(Number.isNaN(parseInt('abc', 10))).toBe(true);
    expect(machineEnvSchema.safeParse({ MACHINE_HEALTH_PORT: 'abc' }).success).toBe(false);
  });
});

describe('machine env schema: 超时 / 间隔类变量（毫秒）', () => {
  it.each(timeoutVars)('%s 接受正整数', (name) => {
    const result = machineEnvSchema.safeParse({ [name]: '1500' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data[name]).toBe(1500);
    }
  });

  it.each(timeoutVars)('%s 拒绝 -1 / 0 / abc / 小数', (name) => {
    for (const value of ['-1', '0', 'abc', '1.5', 'Infinity']) {
      expect(machineEnvSchema.safeParse({ [name]: value }).success, `${name}=${value}`).toBe(false);
    }
  });

  it.each(timeoutVarsAllowZero)('%s 拒绝 -1 / abc / 小数（0 另行允许）', (name) => {
    for (const value of ['-1', 'abc', '1.5', 'Infinity']) {
      expect(machineEnvSchema.safeParse({ [name]: value }).success, `${name}=${value}`).toBe(false);
    }
  });
});

describe('machine env schema: SESSION_ACTIVITY_TIMEOUT（#99 空闲回收）', () => {
  it('默认 1800000（30 分钟）', () => {
    expect(parseMachineEnv({}).SESSION_ACTIVITY_TIMEOUT).toBe(1800000);
  });

  it('接受 0（关闭空闲回收）和正整数', () => {
    for (const value of ['0', 0, '1', '60000']) {
      const result = machineEnvSchema.safeParse({ SESSION_ACTIVITY_TIMEOUT: value });
      expect(result.success, `SESSION_ACTIVITY_TIMEOUT=${value}`).toBe(true);
      if (result.success) {
        expect(result.data.SESSION_ACTIVITY_TIMEOUT).toBe(Number(value));
      }
    }
  });

  it('拒绝负数 / abc / 小数 / Infinity', () => {
    for (const value of ['-1', '-0.5', 'abc', '1.5', 'Infinity']) {
      expect(machineEnvSchema.safeParse({ SESSION_ACTIVITY_TIMEOUT: value }).success, String(value)).toBe(false);
    }
    expect(() => parseMachineEnv({ SESSION_ACTIVITY_TIMEOUT: '-1' })).toThrow(/SESSION_ACTIVITY_TIMEOUT/);
  });

  it('空字符串按未设置 → 默认 30 分钟', () => {
    expect(parseMachineEnv({ SESSION_ACTIVITY_TIMEOUT: '' }).SESSION_ACTIVITY_TIMEOUT).toBe(1800000);
  });
});

describe('machine env schema: SESSION_IDLE_RECLAIM_MIN_MS（#100 提前回收的本机下限）', () => {
  it('默认 300000（5 分钟）', () => {
    expect(parseMachineEnv({}).SESSION_IDLE_RECLAIM_MIN_MS).toBe(300000);
  });

  it('接受正整数', () => {
    expect(parseMachineEnv({ SESSION_IDLE_RECLAIM_MIN_MS: '120000' }).SESSION_IDLE_RECLAIM_MIN_MS).toBe(120000);
  });

  it('拒绝 0 / 负数 / abc / 小数 / Infinity', () => {
    for (const value of ['0', 0, '-1', 'abc', '1.5', 'Infinity']) {
      expect(machineEnvSchema.safeParse({ SESSION_IDLE_RECLAIM_MIN_MS: value }).success, String(value)).toBe(false);
    }
    expect(() => parseMachineEnv({ SESSION_IDLE_RECLAIM_MIN_MS: '0' })).toThrow(/SESSION_IDLE_RECLAIM_MIN_MS/);
  });
});

describe('machine env schema: 身份与连接', () => {
  it('DATA_DIR 接受非空路径，空字符串按未设置', () => {
    expect(parseMachineEnv({ DATA_DIR: '/var/lib/machine' }).DATA_DIR).toBe('/var/lib/machine');
    expect(machineEnvSchema.safeParse({ DATA_DIR: '   ' }).success).toBe(true);
    expect(parseMachineEnv({ DATA_DIR: '   ' }).DATA_DIR).toBe(parseMachineEnv({}).DATA_DIR);
  });

  describe('USER_DATA_DIR（浏览器 profile 根目录）', () => {
    it('未设置 / 空字符串 / 纯空白都按未设置处理（走 <cwd>/data/user-data）', () => {
      expect(parseMachineEnv({}).USER_DATA_DIR).toBeUndefined();
      expect(parseMachineEnv({ USER_DATA_DIR: '' }).USER_DATA_DIR).toBeUndefined();
      expect(parseMachineEnv({ USER_DATA_DIR: '   ' }).USER_DATA_DIR).toBeUndefined();
    });

    it('接受绝对路径', () => {
      expect(parseMachineEnv({ USER_DATA_DIR: '/var/lib/machine/user-data' }).USER_DATA_DIR).toBe(
        '/var/lib/machine/user-data'
      );
    });

    it('相对路径：启动即报错，错误信息里带变量名', () => {
      for (const value of ['data/user-data', './user-data', 'user-data']) {
        expect(() => parseMachineEnv({ USER_DATA_DIR: value })).toThrow(/USER_DATA_DIR.*绝对路径/);
      }
    });

    // 已知坏样本：关闭会话 / 启动清理会对根目录下面的派生目录做递归删除，根目录不能大到误删不起
    it.each([
      ['/', '根目录 /'],
      ['//', '根目录 / 的另一种写法'],
      [path.join(path.sep, 'srv', '..'), '归一化后是 /'],
      [os.homedir(), '用户主目录'],
    ])('%s（%s）：启动即报错', (value) => {
      expect(() => parseMachineEnv({ USER_DATA_DIR: value })).toThrow(/USER_DATA_DIR/);
    });
  });

  it('MACHINE_ID / MACHINE_NAME / CHROME_PATH / MACHINE_IP 可选，原样保留', () => {
    const data = parseMachineEnv({
      MACHINE_ID: 'machine-1',
      MACHINE_NAME: 'Production Machine 1',
      CHROME_PATH: '/opt/google/chrome/chromium',
      MACHINE_IP: '192.168.0.29',
    });
    expect(data).toMatchObject({
      MACHINE_ID: 'machine-1',
      MACHINE_NAME: 'Production Machine 1',
      CHROME_PATH: '/opt/google/chrome/chromium',
      MACHINE_IP: '192.168.0.29',
    });
  });

  it('MANAGER_HOST 必须是 host:port', () => {
    for (const value of ['localhost:50051', 'manager:50051', '10.0.0.1:1', 'mgr.example.com:65535']) {
      const result = machineEnvSchema.safeParse({ MANAGER_HOST: value });
      expect(result.success, value).toBe(true);
      if (result.success) {
        expect(result.data.MANAGER_HOST).toBe(value);
      }
    }
    for (const value of [
      'manager',
      'manager:',
      'manager:0',
      'manager:70000',
      'manager:abc',
      'manager:50051 ',
      'http://manager:50051',
    ]) {
      expect(machineEnvSchema.safeParse({ MANAGER_HOST: value }).success, value).toBe(false);
    }
  });

  it('MACHINE_HEALTH_HOST 默认 0.0.0.0，可改成 127.0.0.1', () => {
    expect(parseMachineEnv({ MACHINE_HEALTH_HOST: '127.0.0.1' }).MACHINE_HEALTH_HOST).toBe('127.0.0.1');
  });
});

describe('machine loadConfig', () => {
  it('缺省的 machineName 取主机名，chromePath 按平台取默认值', async () => {
    const { machineEnv, loadConfig } = await import('../../../machine/config.js');
    const config = loadConfig();
    expect(config.machineId).toBe(machineEnv.MACHINE_ID || config.machineId);
    expect(config.machineName).toBe(machineEnv.MACHINE_NAME || os.hostname());
    expect(config.managerHost).toBe(machineEnv.MANAGER_HOST);
    expect(typeof config.chromePath).toBe('string');
    expect(config.chromePath.length).toBeGreaterThan(0);
    expect(config.dataDir).toBe(machineEnv.DATA_DIR);
    expect(config.tempDir).toBe(`${machineEnv.DATA_DIR}/temp`);
  });

  it('未设置 MACHINE_ID 时每次 loadConfig 生成一个新的 uuid', async () => {
    const { machineEnv, loadConfig } = await import('../../../machine/config.js');
    if (machineEnv.MACHINE_ID) {
      return;
    }
    const first = loadConfig().machineId;
    const second = loadConfig().machineId;
    expect(first).toMatch(/^[0-9a-f-]{36}$/);
    expect(second).not.toBe(first);
  });
});

describe('machine env schema: GRPC_AUTH_SECRET', () => {
  it('缺省 / 空串 / 纯空白都按未设置处理', () => {
    expect(parseMachineEnv({}).GRPC_AUTH_SECRET).toBeUndefined();
    expect(parseMachineEnv({ GRPC_AUTH_SECRET: '' }).GRPC_AUTH_SECRET).toBeUndefined();
    expect(parseMachineEnv({ GRPC_AUTH_SECRET: '   ' }).GRPC_AUTH_SECRET).toBeUndefined();
  });

  it('非空时保留原值（不 trim：密钥里的空格也是有意义的字符）', () => {
    expect(parseMachineEnv({ GRPC_AUTH_SECRET: 'a'.repeat(16) }).GRPC_AUTH_SECRET).toBe('a'.repeat(16));
  });

  it('getGrpcAuthSecret 在调用时读取 process.env', async () => {
    const { getGrpcAuthSecret } = await import('../../../machine/config.js');
    const original = process.env.GRPC_AUTH_SECRET;
    try {
      delete process.env.GRPC_AUTH_SECRET;
      expect(getGrpcAuthSecret()).toBeUndefined();
      process.env.GRPC_AUTH_SECRET = '';
      expect(getGrpcAuthSecret()).toBeUndefined();
      process.env.GRPC_AUTH_SECRET = 'machine-side-secret-value';
      expect(getGrpcAuthSecret()).toBe('machine-side-secret-value');
    } finally {
      if (original === undefined) {
        delete process.env.GRPC_AUTH_SECRET;
      } else {
        process.env.GRPC_AUTH_SECRET = original;
      }
    }
  });
});
