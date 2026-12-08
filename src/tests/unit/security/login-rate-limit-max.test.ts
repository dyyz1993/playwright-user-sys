import { describe, it, expect, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

// graceful-shutdown 全局只能装一次进程信号处理器，它和这里要测的限流无关
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

// 登录服务打桩：限流数的是请求次数，401 响应同样计数
const authService = vi.hoisted(() => ({
  webLogin: vi.fn(),
  authenticateUser: vi.fn(),
}));
vi.mock('../../../services/auth.service.js', () => authService);

const ORIGINALS: Record<string, string | undefined> = {
  NODE_ENV: process.env.NODE_ENV,
  RATE_LIMIT_MAX: process.env.RATE_LIMIT_MAX,
  RATE_LIMIT_LOGIN_MAX: process.env.RATE_LIMIT_LOGIN_MAX,
};

function setEnv(values: Record<string, string | undefined>): void {
  for (const [name, value] of Object.entries(values)) {
    if (value === undefined) {
      delete process.env[name];
    } else {
      process.env[name] = value;
    }
  }
}

/**
 * 以指定限流环境变量起真实应用。限流插件在 NODE_ENV=test 时跳过，
 * 所以这里把 NODE_ENV 置成 production 再构建——端到端 compose 就是这么跑的。
 */
async function buildApp(rateLimitEnv: Record<string, string | undefined>): Promise<FastifyInstance> {
  setEnv({ ...rateLimitEnv, NODE_ENV: 'production' });
  const { buildManager } = await import('../../../manager/app.js');
  const app = await buildManager();
  await app.ready();
  return app;
}

async function loginStatuses(app: FastifyInstance, times: number): Promise<number[]> {
  authService.webLogin.mockRejectedValue(new Error('用户名或密码错误'));
  const statuses: number[] = [];
  for (let i = 0; i < times; i++) {
    const res = await app.inject({
      method: 'POST',
      url: '/api/auth/session',
      payload: { username: 'root', password: 'not-the-right-password' },
    });
    statuses.push(res.statusCode);
  }
  return statuses;
}

/**
 * B-06 验收第 5 条：端到端环境把 RATE_LIMIT_MAX / RATE_LIMIT_LOGIN_MAX 都设成 10000 后，
 * 连续登录 20 次不被 429。上传和建会话的路由级限流不在本用例范围（保持原字面量）。
 */
describe('登录限流上限可配置（RATE_LIMIT_MAX / RATE_LIMIT_LOGIN_MAX）', () => {
  afterEach(() => {
    setEnv(ORIGINALS);
    vi.restoreAllMocks();
  });

  it('两个上限设 10000（端到端 compose 的取值）：连续登录 20 次没有一次 429', async () => {
    const app = await buildApp({ RATE_LIMIT_MAX: '10000', RATE_LIMIT_LOGIN_MAX: '10000' });
    try {
      const statuses = await loginStatuses(app, 20);
      expect(statuses.filter((s) => s === 429)).toEqual([]);
      // 每次都真正走到了登录路由（401 = 登录失败但未被限流）
      expect(new Set(statuses)).toEqual(new Set([401]));
    } finally {
      await app.close();
    }
  });

  it('对照：不设变量时登录第 6 次被 429（默认上限 5 次/分钟）', async () => {
    const app = await buildApp({ RATE_LIMIT_MAX: undefined, RATE_LIMIT_LOGIN_MAX: undefined });
    try {
      const statuses = await loginStatuses(app, 7);
      expect(statuses.slice(0, 5)).toEqual([401, 401, 401, 401, 401]);
      expect(statuses[5]).toBe(429);
      expect(statuses[6]).toBe(429);
    } finally {
      await app.close();
    }
  });

  it('两个上限相互独立：只放宽 RATE_LIMIT_MAX 时，登录第 6 次仍然是 429', async () => {
    const app = await buildApp({ RATE_LIMIT_MAX: '10000', RATE_LIMIT_LOGIN_MAX: undefined });
    try {
      const statuses = await loginStatuses(app, 7);
      expect(statuses[5]).toBe(429);
    } finally {
      await app.close();
    }
  });
});
