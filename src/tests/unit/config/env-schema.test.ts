import { describe, it, expect, afterEach, vi } from 'vitest';
import {
  envObjectSchema,
  envSchema,
  parseEnv,
  getCorsOrigins,
  isHttpsEnabled,
  isDemoEnabled,
  resolveLogLevel,
} from '../../../config/env.js';

/**
 * Manager 环境变量 schema（src/config/env.ts）
 *
 * 每个变量三组用例：合法值 / 非法值 / 缺省值。
 * 原则：行为不变，只是把以前散落在各处的 parseInt + 手工兜底收敛到 schema。
 */

const baseEnv = { ADMIN_PASSWORD: 'test-password-123' };

/** 旧代码的读取方式：裸 parseInt，非法输入静默变成 NaN */
const legacyParseInt = (value: string | undefined, fallback: string) => parseInt(value || fallback, 10);

afterEach(() => {
  vi.restoreAllMocks();
});

describe('manager env schema: 已知坏样本（以前静默变 NaN，现在启动即报错）', () => {
  it.each([
    ['PORT', 'abc'],
    ['GRPC_PORT', 'abc'],
    ['PROXY_PORT', 'abc'],
    ['INSTANCE_TIMEOUT', 'abc'],
    ['MACHINE_MONITOR_INTERVAL', 'abc'],
    ['DB_PORT', 'abc'],
    ['DB_POOL_MIN', 'abc'],
    ['DB_POOL_MAX', 'abc'],
    ['SESSION_TIMEOUT', 'abc'],
    ['DEMO_MAX_SESSIONS', 'abc'],
    ['DEMO_IDLE_TIMEOUT', 'abc'],
  ])('%s=abc 以前 parseInt 得到 NaN，现在 parseEnv 抛错', (name, value) => {
    expect(Number.isNaN(legacyParseInt(value, '1'))).toBe(true);

    const result = envSchema.safeParse({ ...baseEnv, [name]: value });
    expect(result.success).toBe(false);
    if (!result.success) {
      expect(result.error.issues.some((issue) => issue.path[0] === name)).toBe(true);
    }
    expect(() => parseEnv({ ...baseEnv, [name]: value } as Record<string, string>)).toThrow(/环境变量验证失败/);
  });

  it('PORT=abc 时 import env 模块即失败（启动期报错，而不是带着 NaN 继续跑）', async () => {
    const original = process.env.PORT;
    process.env.PORT = 'abc';
    try {
      vi.resetModules();
      await expect(import('../../../config/env.js')).rejects.toThrow(/环境变量验证失败.*PORT/);
    } finally {
      if (original === undefined) {
        delete process.env.PORT;
      } else {
        process.env.PORT = original;
      }
      vi.resetModules();
    }
  });
});

describe('manager env schema: 导出的 env 对象形状', () => {
  it('数字型变量是 number，JWT_EXPIRES_IN 仍是 string', async () => {
    const { env } = await import('../../../config/env.js');
    for (const key of [
      'PORT',
      'DB_PORT',
      'DB_POOL_MIN',
      'DB_POOL_MAX',
      'INSTANCE_TIMEOUT',
      'GRPC_PORT',
      'PROXY_PORT',
      'MACHINE_MONITOR_INTERVAL',
      'MAX_SESSIONS_PER_USER',
      'SESSION_TIMEOUT',
      'SESSION_CONNECT_TIMEOUT_MS',
      'MACHINE_CPU_OVERLOAD_THRESHOLD',
      'MACHINE_MEMORY_OVERLOAD_THRESHOLD',
      'MACHINE_BREAKER_FAILURE_THRESHOLD',
      'MACHINE_BREAKER_COOLDOWN_MS',
      'MACHINE_BREAKER_MAX_COOLDOWN_MS',
      'WEBHOOK_DELIVERY_INTERVAL_MS',
      'WEBHOOK_MAX_DELIVERY_ATTEMPTS',
      'WEBHOOK_MAX_EVENT_AGE_MS',
      'DEMO_MAX_SESSIONS',
      'DEMO_IDLE_TIMEOUT',
    ] as const) {
      expect(typeof env[key], key).toBe('number');
      expect(Number.isInteger(env[key]), key).toBe(true);
    }
    expect(typeof env.JWT_EXPIRES_IN).toBe('string');
    expect(typeof env.ROOT_DIR).toBe('string');
    expect(typeof env.IS_TEST).toBe('boolean');
  });
});

describe('manager env schema: 缺省值与改造前的手工兜底一致', () => {
  it('缺省值一览', () => {
    const data = parseEnv({ ...baseEnv });
    expect(data).toMatchObject({
      PORT: 3000,
      HOST: 'localhost',
      NODE_ENV: 'development',
      GRPC_PORT: 50051,
      PROXY_PORT: 8081,
      INSTANCE_TIMEOUT: 60000,
      MACHINE_MONITOR_INTERVAL: 30000,
      MAX_SESSIONS_PER_USER: 20,
      SESSION_TIMEOUT: 60,
      SESSION_CONNECT_TIMEOUT_MS: 300000,
      MACHINE_CPU_OVERLOAD_THRESHOLD: 85,
      MACHINE_MEMORY_OVERLOAD_THRESHOLD: 90,
      MACHINE_BREAKER_FAILURE_THRESHOLD: 1,
      MACHINE_BREAKER_COOLDOWN_MS: 60000,
      MACHINE_BREAKER_MAX_COOLDOWN_MS: 600000,
      WEBHOOK_DELIVERY_INTERVAL_MS: 5000,
      WEBHOOK_MAX_DELIVERY_ATTEMPTS: 5,
      WEBHOOK_MAX_EVENT_AGE_MS: 3600000,
      DB_TYPE: 'sqlite',
      DB_NAME: 'playwright_user_sys',
      DB_DRIVER: 'better-sqlite3',
      DB_FILENAME: './data/playwright-user-sys.sqlite',
      DB_PORT: 3306,
      DB_POOL_MIN: 2,
      DB_POOL_MAX: 10,
      JWT_EXPIRES_IN: '1d',
      ADMIN_USERNAME: 'admin',
      LOG_LEVEL: 'info',
      DEMO_MAX_SESSIONS: 20,
      DEMO_IDLE_TIMEOUT: 300,
    });
    expect(data.DB_PATH).toBeUndefined();
    expect(data.TZ).toBeUndefined();
    expect(data.JWT_SECRET).toBeUndefined();
  });

  it('空字符串当作未设置（以前靠 `|| default` 落到默认值）', () => {
    const data = parseEnv({
      ...baseEnv,
      PORT: '',
      DB_FILENAME: '',
      LOG_LEVEL: '',
      SESSION_TIMEOUT: '',
      DEMO_MAX_SESSIONS: '',
    });
    expect(data.PORT).toBe(3000);
    expect(data.DB_FILENAME).toBe('./data/playwright-user-sys.sqlite');
    expect(data.LOG_LEVEL).toBe('info');
    expect(data.SESSION_TIMEOUT).toBe(60);
    expect(data.DEMO_MAX_SESSIONS).toBe(20);
  });

  it('缺 ADMIN_PASSWORD 仍然失败', () => {
    expect(envSchema.safeParse({}).success).toBe(false);
  });
});

describe('manager env schema: 端口类变量（PORT / GRPC_PORT / PROXY_PORT / DB_PORT）', () => {
  const portVars = ['PORT', 'GRPC_PORT', 'PROXY_PORT', 'DB_PORT'] as const;

  it.each(portVars)('%s 接受 1..65535', (name) => {
    for (const value of ['1', '80', '3000', '65535', ' 8080 ']) {
      const result = envSchema.safeParse({ ...baseEnv, [name]: value });
      expect(result.success, `${name}=${value}`).toBe(true);
      if (result.success) {
        expect(result.data[name]).toBe(Number(value.trim()));
      }
    }
  });

  it.each(portVars)('%s 拒绝 0 / 70000 / 小数', (name) => {
    for (const value of ['0', '70000', '-1', '80.5', '65536']) {
      const result = envSchema.safeParse({ ...baseEnv, [name]: value });
      expect(result.success, `${name}=${value}`).toBe(false);
    }
  });
});

describe('manager env schema: 超时 / 间隔类变量', () => {
  const timeoutVars = ['INSTANCE_TIMEOUT', 'MACHINE_MONITOR_INTERVAL', 'SESSION_TIMEOUT'] as const;

  it.each(timeoutVars)('%s 接受正整数', (name) => {
    const result = envSchema.safeParse({ ...baseEnv, [name]: '1500' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data[name]).toBe(1500);
    }
  });

  it.each(timeoutVars)('%s 拒绝 -1 / 0 / abc / 小数', (name) => {
    for (const value of ['-1', '0', 'abc', '1.5', 'Infinity']) {
      expect(envSchema.safeParse({ ...baseEnv, [name]: value }).success, `${name}=${value}`).toBe(false);
    }
  });
});

describe('manager env schema: 过载拒绝 / 空闲回收开关（issue #100）', () => {
  it('MACHINE_REJECT_WHEN_OVERLOADED / MACHINE_RECLAIM_IDLE_UNDER_PRESSURE 缺省为 true', () => {
    const data = parseEnv({ ...baseEnv });
    expect(data.MACHINE_REJECT_WHEN_OVERLOADED).toBe('true');
    expect(data.MACHINE_RECLAIM_IDLE_UNDER_PRESSURE).toBe('true');
  });

  it('两个开关只认字面量 true / false', () => {
    const data = parseEnv({
      ...baseEnv,
      MACHINE_REJECT_WHEN_OVERLOADED: 'false',
      MACHINE_RECLAIM_IDLE_UNDER_PRESSURE: 'false',
    });
    expect(data.MACHINE_REJECT_WHEN_OVERLOADED).toBe('false');
    expect(data.MACHINE_RECLAIM_IDLE_UNDER_PRESSURE).toBe('false');
  });

  it.each(['TRUE', '1', 'yes', 'on', 'off'])('两个开关的非法值 %p 启动即报错', (value) => {
    for (const name of ['MACHINE_REJECT_WHEN_OVERLOADED', 'MACHINE_RECLAIM_IDLE_UNDER_PRESSURE']) {
      const result = envSchema.safeParse({ ...baseEnv, [name]: value });
      expect(result.success, `${name}=${value}`).toBe(false);
    }
  });

  it('SESSION_AFFINITY 缺省为 true（会话亲和默认开启）', () => {
    expect(parseEnv({ ...baseEnv }).SESSION_AFFINITY).toBe('true');
  });

  it('SESSION_AFFINITY 只认字面量 true / false', () => {
    expect(parseEnv({ ...baseEnv, SESSION_AFFINITY: 'false' }).SESSION_AFFINITY).toBe('false');
    expect(parseEnv({ ...baseEnv, SESSION_AFFINITY: 'true' }).SESSION_AFFINITY).toBe('true');
  });

  it.each(['TRUE', '1', 'yes', 'on', 'off'])('SESSION_AFFINITY 非法值 %p 启动即报错', (value) => {
    const result = envSchema.safeParse({ ...baseEnv, SESSION_AFFINITY: value });
    expect(result.success, `SESSION_AFFINITY=${value}`).toBe(false);
  });

  it('SESSION_IDLE_RECLAIM_MIN_MS 缺省 300000（5 分钟），接受正整数', () => {
    expect(parseEnv({ ...baseEnv }).SESSION_IDLE_RECLAIM_MIN_MS).toBe(300000);
    expect(parseEnv({ ...baseEnv, SESSION_IDLE_RECLAIM_MIN_MS: '600000' }).SESSION_IDLE_RECLAIM_MIN_MS).toBe(600000);
  });

  it.each(['0', '-1', '1.5', 'abc'])('SESSION_IDLE_RECLAIM_MIN_MS=%p 启动即报错', (value) => {
    const result = envSchema.safeParse({ ...baseEnv, SESSION_IDLE_RECLAIM_MIN_MS: value });
    expect(result.success).toBe(false);
  });

  it('三个变量为空串 / 纯空白时按未设置处理，取默认值', () => {
    const data = parseEnv({
      ...baseEnv,
      MACHINE_REJECT_WHEN_OVERLOADED: '',
      MACHINE_RECLAIM_IDLE_UNDER_PRESSURE: '   ',
      SESSION_IDLE_RECLAIM_MIN_MS: '',
    });
    expect(data.MACHINE_REJECT_WHEN_OVERLOADED).toBe('true');
    expect(data.MACHINE_RECLAIM_IDLE_UNDER_PRESSURE).toBe('true');
    expect(data.SESSION_IDLE_RECLAIM_MIN_MS).toBe(300000);
  });
});

describe('manager env schema: 连接池 DB_POOL_MIN / DB_POOL_MAX', () => {
  it('接受非负整数', () => {
    const result = envSchema.safeParse({ ...baseEnv, DB_POOL_MIN: '0', DB_POOL_MAX: '50' });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.DB_POOL_MIN).toBe(0);
      expect(result.data.DB_POOL_MAX).toBe(50);
    }
  });

  it('拒绝负数 / 小数 / 非数字', () => {
    expect(envSchema.safeParse({ ...baseEnv, DB_POOL_MIN: '-1' }).success).toBe(false);
    expect(envSchema.safeParse({ ...baseEnv, DB_POOL_MAX: '2.5' }).success).toBe(false);
    expect(envSchema.safeParse({ ...baseEnv, DB_POOL_MAX: 'many' }).success).toBe(false);
  });

  it('min > max 报错，min = max 合法', () => {
    const tooSmallMax = envSchema.safeParse({ ...baseEnv, DB_POOL_MIN: '5', DB_POOL_MAX: '4' });
    expect(tooSmallMax.success).toBe(false);
    if (!tooSmallMax.success) {
      expect(tooSmallMax.error.issues.some((issue) => issue.path[0] === 'DB_POOL_MAX')).toBe(true);
    }
    expect(envSchema.safeParse({ ...baseEnv, DB_POOL_MIN: '4', DB_POOL_MAX: '4' }).success).toBe(true);
  });
});

describe('manager env schema: LOG_LEVEL', () => {
  it('接受 pino 的全部 level（大小写不敏感，统一转小写）', () => {
    for (const value of ['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']) {
      const result = envSchema.safeParse({ ...baseEnv, LOG_LEVEL: value });
      expect(result.success, value).toBe(true);
      if (result.success) {
        expect(result.data.LOG_LEVEL).toBe(value);
      }
    }
    expect(parseEnv({ ...baseEnv, LOG_LEVEL: 'DEBUG' }).LOG_LEVEL).toBe('debug');
    expect(parseEnv({ ...baseEnv, LOG_LEVEL: ' Warn ' }).LOG_LEVEL).toBe('warn');
  });

  it('拒绝非法 level', () => {
    for (const value of ['verbose', '20', 'on']) {
      const result = envSchema.safeParse({ ...baseEnv, LOG_LEVEL: value });
      expect(result.success, value).toBe(false);
    }
  });

  it('缺省 / 空字符串为 info', () => {
    expect(parseEnv({ ...baseEnv }).LOG_LEVEL).toBe('info');
    expect(parseEnv({ ...baseEnv, LOG_LEVEL: '' }).LOG_LEVEL).toBe('info');
  });

  describe('resolveLogLevel（pino-config 调用时读取）', () => {
    const original = process.env.LOG_LEVEL;

    afterEach(() => {
      if (original === undefined) {
        delete process.env.LOG_LEVEL;
      } else {
        process.env.LOG_LEVEL = original;
      }
    });

    it('未设置为 info', () => {
      delete process.env.LOG_LEVEL;
      expect(resolveLogLevel()).toBe('info');
    });

    it('读取调用时的值', () => {
      process.env.LOG_LEVEL = 'error';
      expect(resolveLogLevel()).toBe('error');
    });

    it('非法 level 抛错（以前是 pino 创建 logger 时抛，现在提前）', () => {
      process.env.LOG_LEVEL = 'verbose';
      expect(() => resolveLogLevel()).toThrow(/环境变量验证失败.*LOG_LEVEL/);
    });
  });
});

describe('manager env schema: DB_FILENAME / SESSION_TIMEOUT / TZ', () => {
  it('DB_FILENAME 接受任意非空路径', () => {
    expect(parseEnv({ ...baseEnv, DB_FILENAME: '/var/lib/app/db.sqlite' }).DB_FILENAME).toBe('/var/lib/app/db.sqlite');
    // 空白字符串当作未设置，落到默认值（以前 `|| default` 的行为）
    expect(parseEnv({ ...baseEnv, DB_FILENAME: '   ' }).DB_FILENAME).toBe('./data/playwright-user-sys.sqlite');
  });

  it('TZ 可选，原样保留', () => {
    expect(parseEnv({ ...baseEnv, TZ: 'Asia/Shanghai' }).TZ).toBe('Asia/Shanghai');
  });
});

describe('manager env schema: DB_DRIVER', () => {
  it('接受两个枚举值，缺省 better-sqlite3', () => {
    expect(parseEnv({ ...baseEnv, DB_DRIVER: 'node-sqlite' }).DB_DRIVER).toBe('node-sqlite');
    expect(parseEnv({ ...baseEnv, DB_DRIVER: '' }).DB_DRIVER).toBe('better-sqlite3');
  });

  it('拒绝枚举之外的值（以前 as DbDriver 断言会放行）', () => {
    expect(envSchema.safeParse({ ...baseEnv, DB_DRIVER: 'postgres' }).success).toBe(false);
  });
});

describe('manager env schema: JWT_SECRET', () => {
  it('开发 / 测试环境可选，且不限制长度', () => {
    expect(parseEnv({ ...baseEnv, NODE_ENV: 'test' }).JWT_SECRET).toBeUndefined();
    expect(parseEnv({ ...baseEnv, NODE_ENV: 'development', JWT_SECRET: 'short' }).JWT_SECRET).toBe('short');
  });

  it('生产环境必填', () => {
    const result = envSchema.safeParse({ ...baseEnv, NODE_ENV: 'production' });
    expect(result.success).toBe(false);
  });

  it('生产环境至少 32 位（新增：以前要到签发 token 时才由 getJwtSecret 抛错）', () => {
    expect(envSchema.safeParse({ ...baseEnv, NODE_ENV: 'production', JWT_SECRET: 'a'.repeat(31) }).success).toBe(false);
    expect(envSchema.safeParse({ ...baseEnv, NODE_ENV: 'production', JWT_SECRET: 'a'.repeat(32) }).success).toBe(true);
  });

  it('单元测试 / CI 实际使用的 secret 都满足生产环境的长度要求', () => {
    const secrets = [
      'test-secret-key-for-testing-only-32chars',
      'test_secret_key_for_testing_only_do_not_use_in_production',
    ];
    for (const secret of secrets) {
      expect(secret.length, secret).toBeGreaterThanOrEqual(32);
    }
  });
});

describe('manager env schema: DEMO_MAX_SESSIONS / DEMO_IDLE_TIMEOUT', () => {
  it('缺省 20 / 300', () => {
    const data = parseEnv({ ...baseEnv });
    expect(data.DEMO_MAX_SESSIONS).toBe(20);
    expect(data.DEMO_IDLE_TIMEOUT).toBe(300);
  });

  it('接受上限内的正整数', () => {
    const data = parseEnv({ ...baseEnv, DEMO_MAX_SESSIONS: '100000', DEMO_IDLE_TIMEOUT: '31536000' });
    expect(data.DEMO_MAX_SESSIONS).toBe(100000);
    expect(data.DEMO_IDLE_TIMEOUT).toBe(31536000);
  });

  it('拒绝 0 / 负数 / 小数 / 超上限 / 非数字', () => {
    for (const value of ['0', '-1', '2.5', '100001', 'abc']) {
      expect(envSchema.safeParse({ ...baseEnv, DEMO_MAX_SESSIONS: value }).success, value).toBe(false);
    }
    for (const value of ['0', '-1', '2.5', '31536001', 'abc']) {
      expect(envSchema.safeParse({ ...baseEnv, DEMO_IDLE_TIMEOUT: value }).success, value).toBe(false);
    }
  });
});

describe('调用时读取的变量：CORS_ORIGINS', () => {
  const original = process.env.CORS_ORIGINS;

  afterEach(() => {
    if (original === undefined) {
      delete process.env.CORS_ORIGINS;
    } else {
      process.env.CORS_ORIGINS = original;
    }
    vi.restoreAllMocks();
  });

  it('未设置：非生产环境为本地开发地址', () => {
    delete process.env.CORS_ORIGINS;
    expect(getCorsOrigins('test')).toEqual(['http://localhost:3000', 'http://localhost:5173']);
    expect(getCorsOrigins('development')).toEqual(['http://localhost:3000', 'http://localhost:5173']);
  });

  it('未设置：生产环境为空列表（不放行任何来源）', () => {
    delete process.env.CORS_ORIGINS;
    expect(getCorsOrigins('production')).toEqual([]);
  });

  it('逗号分隔，去掉首尾空白', () => {
    process.env.CORS_ORIGINS = 'https://a.example.com, https://b.example.com';
    expect(getCorsOrigins('test')).toEqual(['https://a.example.com', 'https://b.example.com']);
  });

  it('空项被丢弃', () => {
    process.env.CORS_ORIGINS = 'https://a.example.com,, ,https://b.example.com,';
    expect(getCorsOrigins('test')).toEqual(['https://a.example.com', 'https://b.example.com']);
  });

  it('空字符串 / 只有分隔符：按未设置处理', () => {
    process.env.CORS_ORIGINS = '';
    expect(getCorsOrigins('test')).toEqual(['http://localhost:3000', 'http://localhost:5173']);
    process.env.CORS_ORIGINS = ' , ';
    expect(getCorsOrigins('production')).toEqual([]);
  });

  it('保留通配符 *（e2e compose 在用）', () => {
    process.env.CORS_ORIGINS = '*';
    expect(getCorsOrigins('test')).toEqual(['*']);
  });
});

describe('调用时读取的变量：HTTPS / DEMO_ENABLED', () => {
  const originals = { HTTPS: process.env.HTTPS, DEMO_ENABLED: process.env.DEMO_ENABLED };

  afterEach(() => {
    for (const [name, value] of Object.entries(originals)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
    vi.restoreAllMocks();
  });

  it('HTTPS 只有字面量 true 才开启（大小写、1、yes 都不认，与历史行为一致）', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    delete process.env.HTTPS;
    expect(isHttpsEnabled()).toBe(false);

    process.env.HTTPS = 'true';
    expect(isHttpsEnabled()).toBe(true);

    process.env.HTTPS = 'false';
    expect(isHttpsEnabled()).toBe(false);
    expect(warn).not.toHaveBeenCalled();

    for (const value of ['TRUE', '1', 'yes']) {
      process.env.HTTPS = value;
      expect(isHttpsEnabled(), value).toBe(false);
    }
    expect(warn).toHaveBeenCalled();
  });

  it('DEMO_ENABLED 只有字面量 false 才关闭', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    delete process.env.DEMO_ENABLED;
    expect(isDemoEnabled()).toBe(true);

    process.env.DEMO_ENABLED = 'true';
    expect(isDemoEnabled()).toBe(true);

    process.env.DEMO_ENABLED = 'false';
    expect(isDemoEnabled()).toBe(false);

    process.env.DEMO_ENABLED = '0';
    expect(isDemoEnabled()).toBe(true);
    expect(warn).toHaveBeenCalled();
  });
});

describe('manager env schema: GRPC_AUTH_SECRET', () => {
  it('缺省 / 空串 / 纯空白都按未设置处理', () => {
    expect(envObjectSchema.shape.GRPC_AUTH_SECRET.safeParse(undefined).data).toBeUndefined();
    expect(envObjectSchema.shape.GRPC_AUTH_SECRET.safeParse('').data).toBeUndefined();
    expect(envObjectSchema.shape.GRPC_AUTH_SECRET.safeParse('   ').data).toBeUndefined();
  });

  it('非空时保留原值', () => {
    expect(envObjectSchema.shape.GRPC_AUTH_SECRET.safeParse('a'.repeat(16)).data).toBe('a'.repeat(16));
  });

  it('getGrpcAuthSecret 在调用时读取 process.env', async () => {
    const { getGrpcAuthSecret } = await import('../../../config/env.js');
    const original = process.env.GRPC_AUTH_SECRET;
    try {
      delete process.env.GRPC_AUTH_SECRET;
      expect(getGrpcAuthSecret()).toBeUndefined();
      process.env.GRPC_AUTH_SECRET = '';
      expect(getGrpcAuthSecret()).toBeUndefined();
      process.env.GRPC_AUTH_SECRET = 'manager-side-secret-value';
      expect(getGrpcAuthSecret()).toBe('manager-side-secret-value');
    } finally {
      if (original === undefined) {
        delete process.env.GRPC_AUTH_SECRET;
      } else {
        process.env.GRPC_AUTH_SECRET = original;
      }
    }
  });
});

describe('manager env schema: webhook 投递器（WEBHOOK_DELIVERY_INTERVAL_MS / WEBHOOK_MAX_DELIVERY_ATTEMPTS / WEBHOOK_MAX_EVENT_AGE_MS）', () => {
  it.each([
    ['WEBHOOK_DELIVERY_INTERVAL_MS', '0'],
    ['WEBHOOK_MAX_EVENT_AGE_MS', '0'],
    ['WEBHOOK_MAX_DELIVERY_ATTEMPTS', '1'],
  ])('%s 接受最小值 %s', (name, value) => {
    const result = envSchema.safeParse({ ...baseEnv, [name]: value });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data[name]).toBe(Number(value));
    }
  });

  it.each([
    ['WEBHOOK_DELIVERY_INTERVAL_MS', '0'],
    ['WEBHOOK_MAX_EVENT_AGE_MS', '0'],
    ['WEBHOOK_MAX_DELIVERY_ATTEMPTS', '0'],
  ])('%s 对 %s 的取舍符合各自的语义', (name, value) => {
    const result = envSchema.safeParse({ ...baseEnv, [name]: value });
    expect(result.success, `${name}=${value}`).toBe(name === 'WEBHOOK_MAX_DELIVERY_ATTEMPTS' ? false : true);
  });

  it.each(['WEBHOOK_DELIVERY_INTERVAL_MS', 'WEBHOOK_MAX_DELIVERY_ATTEMPTS', 'WEBHOOK_MAX_EVENT_AGE_MS'])(
    '%s 拒绝 abc / -1 / 1.5 / Infinity',
    (name) => {
      for (const value of ['abc', '-1', '1.5', 'Infinity']) {
        const result = envSchema.safeParse({ ...baseEnv, [name]: value });
        expect(result.success, `${name}=${value}`).toBe(false);
        if (!result.success) {
          expect(result.error.issues.some((issue) => issue.path[0] === name)).toBe(true);
        }
      }
      expect(() => parseEnv({ ...baseEnv, [name]: 'abc' } as Record<string, string>)).toThrow(/环境变量验证失败/);
    }
  );

  it('空字符串 / 纯空白当作未设置，取默认值', () => {
    const data = parseEnv({
      ...baseEnv,
      WEBHOOK_DELIVERY_INTERVAL_MS: '',
      WEBHOOK_MAX_DELIVERY_ATTEMPTS: '   ',
      WEBHOOK_MAX_EVENT_AGE_MS: '',
    });
    expect(data.WEBHOOK_DELIVERY_INTERVAL_MS).toBe(5000);
    expect(data.WEBHOOK_MAX_DELIVERY_ATTEMPTS).toBe(5);
    expect(data.WEBHOOK_MAX_EVENT_AGE_MS).toBe(3600000);
  });
});
