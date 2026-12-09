import { describe, it, expect, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import { existsSync } from 'fs';
import { fileURLToPath } from 'url';
import {
  resolveRateLimitMax,
  resolveLoginRateLimitMax,
  getGlobalRateLimitMax,
  getLoginRateLimitMax,
} from '../../../config/rate-limit.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '../../../..');
const srcDir = path.join(projectRoot, 'src');

interface RateLimitConfig {
  /** 路由里写的上限原文：字面量数字，或「读环境变量的函数调用」 */
  max: string;
  timeWindow: string;
}

function fileHasRateLimit(filePath: string): RateLimitConfig | null {
  if (!fs.existsSync(filePath)) return null;
  const content = fs.readFileSync(filePath, 'utf-8');
  const m = content.match(
    /rateLimit\s*:\s*\{[\s\S]*?max\s*:\s*(\d+|getLoginRateLimitMax\(\))\s*,[\s\S]*?timeWindow\s*:\s*'([^']+)'/
  );
  if (m) return { max: m[1], timeWindow: m[2] };
  return null;
}

function routeHasRateLimit(filePath: string, method: string, routePath: string): RateLimitConfig | null {
  if (!fs.existsSync(filePath)) return null;
  const content = fs.readFileSync(filePath, 'utf-8');
  const esc = routePath.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const re = new RegExp(
    'fastify\\.' +
      method.toLowerCase() +
      '\\s*\\(\\s*[\'"`]' +
      esc +
      '[\'"`]' +
      '\\s*,[\\s\\S]*?rateLimit\\s*:\\s*\\{[\\s\\S]*?max\\s*:\\s*(\\d+|getLoginRateLimitMax\\(\\))' +
      '[\\s\\S]*?timeWindow\\s*:\\s*[\'"`]([^\'"`]+)[\'"`]',
    'm'
  );
  const m = content.match(re);
  if (m) return { max: m[1], timeWindow: m[2] };
  return null;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe('限流上限解析（src/config/rate-limit.ts）', () => {
  const originals = {
    RATE_LIMIT_MAX: process.env.RATE_LIMIT_MAX,
    RATE_LIMIT_LOGIN_MAX: process.env.RATE_LIMIT_LOGIN_MAX,
  };

  afterEach(() => {
    for (const [name, value] of Object.entries(originals)) {
      if (value === undefined) {
        delete process.env[name];
      } else {
        process.env[name] = value;
      }
    }
  });

  describe('resolveRateLimitMax（全局限流，RATE_LIMIT_MAX）', () => {
    it('不设置环境变量时默认上限是 100（保留原语义）', () => {
      expect(resolveRateLimitMax(undefined)).toBe(100);
    });

    it('设了正整数就按设置的值', () => {
      expect(resolveRateLimitMax('80')).toBe(80);
      expect(resolveRateLimitMax('10000')).toBe(10000);
    });

    it.each(['0', '-1', '2.5', 'abc'])('非法值 %p 回落到 100 并打一条带变量名和原始值的警告', (value) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      expect(resolveRateLimitMax(value)).toBe(100);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('RATE_LIMIT_MAX');
      expect(String(warn.mock.calls[0]?.[0])).toContain(value);
    });

    it.each(['', '   '])('空串 / 纯空白按未设置处理：默认 100，不打警告', (value) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      expect(resolveRateLimitMax(value)).toBe(100);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('resolveLoginRateLimitMax（登录限流，RATE_LIMIT_LOGIN_MAX）', () => {
    it('不设置环境变量时默认上限是 5（保留原语义）', () => {
      expect(resolveLoginRateLimitMax(undefined)).toBe(5);
    });

    it('设了正整数就按设置的值', () => {
      expect(resolveLoginRateLimitMax('10')).toBe(10);
      expect(resolveLoginRateLimitMax('10000')).toBe(10000);
    });

    it.each(['0', '-1', '2.5', 'abc'])('非法值 %p 回落到 5 并打一条带变量名和原始值的警告', (value) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      expect(resolveLoginRateLimitMax(value)).toBe(5);
      expect(warn).toHaveBeenCalledTimes(1);
      expect(String(warn.mock.calls[0]?.[0])).toContain('RATE_LIMIT_LOGIN_MAX');
      expect(String(warn.mock.calls[0]?.[0])).toContain(value);
    });

    it.each(['', '   '])('空串 / 纯空白按未设置处理：默认 5，不打警告', (value) => {
      const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
      expect(resolveLoginRateLimitMax(value)).toBe(5);
      expect(warn).not.toHaveBeenCalled();
    });
  });

  describe('调用时读取（getGlobalRateLimitMax / getLoginRateLimitMax）', () => {
    it('import 之后设置 / 删除环境变量也能生效（插件与路由注册时才读取）', async () => {
      delete process.env.RATE_LIMIT_MAX;
      delete process.env.RATE_LIMIT_LOGIN_MAX;
      const fresh = await import('../../../config/rate-limit.js');
      expect(fresh.getGlobalRateLimitMax()).toBe(100);
      expect(fresh.getLoginRateLimitMax()).toBe(5);

      process.env.RATE_LIMIT_MAX = '42';
      process.env.RATE_LIMIT_LOGIN_MAX = '9';
      expect(fresh.getGlobalRateLimitMax()).toBe(42);
      expect(fresh.getLoginRateLimitMax()).toBe(9);
    });
  });
});

describe('Global rate limit in plugins/index.ts', () => {
  it('should have global rate limit configured', () => {
    const content = fs.readFileSync(path.join(srcDir, 'plugins/index.ts'), 'utf-8');
    expect(content).toContain('@fastify/rate-limit');
    expect(content).toContain('max:');
    expect(content).toContain('timeWindow:');
  });

  it('上限来自 getGlobalRateLimitMax()，不再把字面量 max: 100 写死在插件里', () => {
    const content = fs.readFileSync(path.join(srcDir, 'plugins/index.ts'), 'utf-8');
    expect(content).toContain('max: getGlobalRateLimitMax()');
    expect(content).not.toMatch(/max:\s*100\b/);
    expect(content).toContain("timeWindow: '1 minute'");
  });

  it('should use IP-based key generation, still skipped in test env', () => {
    const content = fs.readFileSync(path.join(srcDir, 'plugins/index.ts'), 'utf-8');
    expect(content).toContain('keyGenerator');
    expect(content).toContain('request.ip');
    expect(content).toContain("process.env.NODE_ENV !== 'test'");
  });
});

describe('Login endpoints - rate limit max from RATE_LIMIT_LOGIN_MAX (default 5 req/min)', () => {
  const cases = [
    { file: 'auth.routes.ts', method: 'POST', path: '/login' },
    { file: 'admin-api-auth.routes.ts', method: 'POST', path: '/api/admin/login' },
    { file: 'console-api/auth.routes.ts', method: 'POST', path: '/api/auth/session' },
  ];
  for (const c of cases) {
    it(`${c.method} ${c.path} in ${c.file} reads getLoginRateLimitMax(), window is 1 minute`, () => {
      const rl = routeHasRateLimit(path.join(srcDir, 'routes', c.file), c.method, c.path);
      expect(rl).not.toBeNull();
      expect(rl!.max).toBe('getLoginRateLimitMax()');
      expect(rl!.timeWindow).toContain('minute');
    });
  }

  it('旧后台登录路由已随 F-13 删除：admin/auth.routes.ts 只剩 /viewer 跳转，不再有 /admin/login 或限流配置', () => {
    const content = fs.readFileSync(path.join(srcDir, 'routes/admin/auth.routes.ts'), 'utf-8');
    expect(content).not.toContain('/admin/login');
    expect(content).not.toContain('/admin/logout');
    expect(content).not.toContain('rateLimit');
    // 旧路由还活着的话上面的断言是空跑：确认文件确实被读到且非空
    expect(content.length).toBeGreaterThan(0);
  });

  it('登录限流的默认值语义保留：不设 RATE_LIMIT_LOGIN_MAX 时上限是 5', () => {
    expect(resolveLoginRateLimitMax(undefined)).toBe(5);
  });
});

describe('File upload endpoints - strict rate limit (10 req/min)', () => {
  const cases = [
    { file: 'file.routes.ts', method: 'POST', path: '/api/files/upload' },
    { file: 'file.routes.ts', method: 'POST', path: '/api/files/upload-temp' },
    { file: 'file.routes.ts', method: 'POST', path: '/api/files/upload-session' },
  ];
  for (const c of cases) {
    it(`${c.method} ${c.path} should have rate limit <= 10 req/min`, () => {
      const rl = routeHasRateLimit(path.join(srcDir, 'routes', c.file), c.method, c.path);
      expect(rl).not.toBeNull();
      expect(rl!.max).toMatch(/^\d+$/);
      expect(parseInt(rl!.max, 10)).toBeLessThanOrEqual(10);
      expect(rl!.timeWindow).toContain('minute');
    });
  }
});

describe('Password & API key endpoints - strict rate limit (5 req/min)', () => {
  const cases = [
    { file: 'user.routes.ts', method: 'PUT', path: '/me/password' },
    { file: 'user.routes.ts', method: 'POST', path: '/me/apikey/regenerate' },
  ];
  for (const c of cases) {
    it(`${c.method} ${c.path} should have rate limit <= 5 req/min`, () => {
      const rl = routeHasRateLimit(path.join(srcDir, 'routes', c.file), c.method, c.path);
      expect(rl).not.toBeNull();
      expect(rl!.max).toMatch(/^\d+$/);
      expect(parseInt(rl!.max, 10)).toBeLessThanOrEqual(5);
      expect(rl!.timeWindow).toContain('minute');
    });
  }
});

describe('Session creation - rate limited', () => {
  it('POST / should have rate limit <= 30 req/min', () => {
    const rl = routeHasRateLimit(path.join(srcDir, 'routes/session.routes.ts'), 'POST', '/');
    expect(rl).not.toBeNull();
    expect(rl!.max).toMatch(/^\d+$/);
    expect(parseInt(rl!.max, 10)).toBeLessThanOrEqual(30);
    expect(rl!.timeWindow).toContain('minute');
  });
});

describe('Demo endpoints - rate limited', () => {
  it('POST /api/demo/session should have rate limit', () => {
    const rl = routeHasRateLimit(path.join(srcDir, 'routes/demo.routes.ts'), 'POST', '/api/demo/session');
    expect(rl).not.toBeNull();
    expect(rl!.max).toMatch(/^\d+$/);
    expect(parseInt(rl!.max, 10)).toBeLessThanOrEqual(5);
  });
});

describe('GET endpoints do not need route-level rate limit (global covers them)', () => {
  it('GET /me in auth.routes.ts should NOT have route-level rate limit', () => {
    const rl = routeHasRateLimit(path.join(srcDir, 'routes/auth.routes.ts'), 'GET', '/me');
    expect(rl).toBeNull();
  });
});

describe('All sensitive route files must contain rate limit config', () => {
  const files = [
    'auth.routes.ts',
    'file.routes.ts',
    'user.routes.ts',
    'session.routes.ts',
    'demo.routes.ts',
    'admin-api-auth.routes.ts',
    'console-api/auth.routes.ts',
  ];
  for (const f of files) {
    it(`${f} should have rate limit config`, () => {
      const rl = fileHasRateLimit(path.join(srcDir, 'routes', f));
      expect(rl).not.toBeNull();
    });
  }
});

describe('End-to-end compose loosens both rate limit maxes (B-06 验收第 5 条)', () => {
  const composePath = path.join(projectRoot, 'docker', 'docker-compose.e2e.yml');

  it('docker/docker-compose.e2e.yml 确实读到了内容（防空跑）', () => {
    expect(existsSync(composePath)).toBe(true);
    const content = fs.readFileSync(composePath, 'utf-8');
    expect(content.length).toBeGreaterThan(0);
  });

  it('RATE_LIMIT_MAX 与 RATE_LIMIT_LOGIN_MAX 在端到端环境都是 10000', () => {
    const content = fs.readFileSync(composePath, 'utf-8');
    expect(content).toContain('RATE_LIMIT_MAX=10000');
    expect(content).toContain('RATE_LIMIT_LOGIN_MAX=10000');
  });
});
