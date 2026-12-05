import { describe, it, expect } from 'vitest';
import os from 'os';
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
  'SESSION_ACTIVITY_TIMEOUT',
] as const;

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
      SESSION_ACTIVITY_TIMEOUT: 10000,
      DATA_DIR: expect.stringMatching(/data$/),
      MACHINE_ID: undefined,
      MACHINE_NAME: undefined,
      MANAGER_HOST: 'localhost:50051',
      CHROME_PATH: undefined,
      MACHINE_IP: undefined,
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
});

describe('machine env schema: 身份与连接', () => {
  it('DATA_DIR 接受非空路径，空字符串按未设置', () => {
    expect(parseMachineEnv({ DATA_DIR: '/var/lib/machine' }).DATA_DIR).toBe('/var/lib/machine');
    expect(machineEnvSchema.safeParse({ DATA_DIR: '   ' }).success).toBe(true);
    expect(parseMachineEnv({ DATA_DIR: '   ' }).DATA_DIR).toBe(parseMachineEnv({}).DATA_DIR);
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
