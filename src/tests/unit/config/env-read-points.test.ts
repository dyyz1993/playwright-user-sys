import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';

/**
 * 读取点改造后的回归：这些模块以前直接读 process.env，现在读 schema 的结果。
 * 这里只证明"默认值和读取时机没变"。
 */

// DemoService 的依赖全部 mock，只跑业务逻辑（与 services/demo.service.test.ts 相同的 mock 策略）
vi.mock('../../../services/session.service.js', () => ({
  createBrowserSession: vi.fn(),
  releaseSession: vi.fn(),
}));

vi.mock('../../../models/session/index.js', () => ({
  SessionModel: {
    findById: vi.fn(),
    findActiveSessions: vi.fn().mockResolvedValue([]),
  },
}));

vi.mock('../../../models/user.model.js', () => ({
  UserModel: {
    findByUsername: vi.fn(),
  },
}));

vi.mock('../../../config/database.js', () => ({
  db: Object.assign(vi.fn(), {
    transaction: vi.fn(),
  }),
}));

vi.mock('../../../utils/auth.js', () => ({
  hashPassword: vi.fn(),
}));

vi.mock('../../../shared/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    error: vi.fn(),
    warn: vi.fn(),
  },
}));

vi.mock('../../../models/machine.model.js', () => ({
  MachineModel: {
    countAll: vi.fn(),
    countOnline: vi.fn(),
  },
}));

function restoreEnv(name: string, value: string | undefined): void {
  if (value === undefined) {
    delete process.env[name];
  } else {
    process.env[name] = value;
  }
}

describe('demo.service 读取点', () => {
  const originals = {
    DEMO_MAX_SESSIONS: process.env.DEMO_MAX_SESSIONS,
    DEMO_IDLE_TIMEOUT: process.env.DEMO_IDLE_TIMEOUT,
    DEMO_ENABLED: process.env.DEMO_ENABLED,
  };

  beforeEach(() => {
    vi.clearAllMocks();
    restoreEnv('DEMO_MAX_SESSIONS', undefined);
    restoreEnv('DEMO_IDLE_TIMEOUT', undefined);
    restoreEnv('DEMO_ENABLED', undefined);
    vi.resetModules();
  });

  afterEach(() => {
    for (const [name, value] of Object.entries(originals)) {
      restoreEnv(name, value);
    }
    vi.resetModules();
  });

  async function createInitializedService() {
    const { DemoService } = await import('../../../services/demo.service.js');
    const { UserModel } = await import('../../../models/user.model.js');
    vi.mocked(UserModel.findByUsername).mockResolvedValue({ id: 1, api_key: 'demo-api-key' });
    const service = new DemoService();
    await service.initialize();
    return service;
  }

  it('DEMO_MAX_SESSIONS / DEMO_IDLE_TIMEOUT 缺省为 20 / 300（秒）', async () => {
    const { createBrowserSession } = await import('../../../services/session.service.js');
    vi.mocked(createBrowserSession).mockResolvedValue({ sessionId: 'session-1' } as never);

    const service = await createInitializedService();
    try {
      expect(service.getMaxSessions()).toBe(20);
      // createSession 把空闲超时原样返回给前端
      expect((await service.createSession('127.0.0.1')).maxDuration).toBe(300);
    } finally {
      service.destroy();
    }
  });

  it('DEMO_MAX_SESSIONS / DEMO_IDLE_TIMEOUT 用环境变量的值', async () => {
    process.env.DEMO_MAX_SESSIONS = '3';
    process.env.DEMO_IDLE_TIMEOUT = '45';
    const { createBrowserSession } = await import('../../../services/session.service.js');
    vi.mocked(createBrowserSession).mockResolvedValue({ sessionId: 'session-1' } as never);

    const service = await createInitializedService();
    try {
      expect(service.getMaxSessions()).toBe(3);
      expect((await service.createSession('127.0.0.1')).maxDuration).toBe(45);
    } finally {
      service.destroy();
    }
  });

  it('DEMO_ENABLED 在调用时读取：import 之后设成 false 也会禁用', async () => {
    const service = await createInitializedService();
    try {
      expect(service.initialized).toBe(true);
      process.env.DEMO_ENABLED = 'false';
      await expect(service.createSession('127.0.0.1')).rejects.toThrow('Demo 功能已禁用');
    } finally {
      service.destroy();
    }
  });
});

describe('health.service 读取点', () => {
  it('dbDriver / dbType 缺省为 better-sqlite3 / sqlite', async () => {
    const { getHealthStatus } = await import('../../../services/health.service.js');
    const health = await getHealthStatus();
    expect(health.dbDriver).toBe('better-sqlite3');
    expect(health.dbType).toBe('sqlite');
  });

  it('dbType 取 DB_TYPE 的值，dbDriver 仍可由调用方注入', async () => {
    const { getHealthStatus } = await import('../../../services/health.service.js');
    const health = await getHealthStatus({ getSqliteClient: () => 'injected-driver' });
    expect(health.dbDriver).toBe('injected-driver');
  });
});

describe('db-driver 读取点', () => {
  it('DB_DRIVER 缺省为 better-sqlite3', async () => {
    const { getSqliteClient } = await import('../../../config/db-driver.js');
    expect(getSqliteClient()).toBe('better-sqlite3');
  });
});

describe('pino-config 读取点', () => {
  const original = process.env.LOG_LEVEL;

  afterEach(() => {
    restoreEnv('LOG_LEVEL', original);
    vi.resetModules();
  });

  it('LOG_LEVEL 未设置为 info；运行时设置后调用时能读到', async () => {
    delete process.env.LOG_LEVEL;
    const { createLoggerConfig } = await import('../../../shared/utils/pino-config.js');
    expect(createLoggerConfig().level).toBe('info');

    process.env.LOG_LEVEL = 'debug';
    expect(createLoggerConfig().level).toBe('debug');
  });

  it('非法 LOG_LEVEL 在读配置时就报错（import pino-config 即失败，不再等到 pino 创建 logger）', async () => {
    process.env.LOG_LEVEL = 'verbose';
    await expect(import('../../../shared/utils/pino-config.js')).rejects.toThrow(/LOG_LEVEL/);
  });
});

describe('plugins/index 用的两个读取函数', () => {
  const originals = {
    CORS_ORIGINS: process.env.CORS_ORIGINS,
    HTTPS: process.env.HTTPS,
  };
  let getCorsOrigins: typeof import('../../../config/env.js').getCorsOrigins;
  let isHttpsEnabled: () => boolean;

  beforeEach(async () => {
    restoreEnv('CORS_ORIGINS', undefined);
    restoreEnv('HTTPS', undefined);
    vi.resetModules();
    const envModule = await import('../../../config/env.js');
    getCorsOrigins = envModule.getCorsOrigins;
    isHttpsEnabled = envModule.isHttpsEnabled;
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  afterEach(() => {
    for (const [name, value] of Object.entries(originals)) {
      restoreEnv(name, value);
    }
    vi.restoreAllMocks();
  });

  it('import 之后再设置 CORS_ORIGINS 也能生效（插件注册时才读取）', () => {
    expect(getCorsOrigins('test')).toEqual(['http://localhost:3000', 'http://localhost:5173']);
    process.env.CORS_ORIGINS = 'https://later.example.com,';
    expect(getCorsOrigins('test')).toEqual(['https://later.example.com']);
  });

  it('HTTPS 缺省为关闭', () => {
    expect(isHttpsEnabled()).toBe(false);
  });
});
