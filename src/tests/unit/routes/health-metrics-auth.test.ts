import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildManager } from '../../../manager/app.js';
import { generateToken } from '../../../utils/auth.js';
import { UserModel } from '../../../models/user.model.js';
import type { User } from '../../../models/user.model.js';
import { UserRole, UserStatus } from '../../../shared/types/index.js';

// 这个插件全局只能注册一次（装的是 process 信号处理器），同一个进程里第二次起应用会直接抛错；
// 它管的是进程退出流程，和这里测的认证无关
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

/**
 * GET /api/health/metrics 报的是系统指标，只允许管理员读。
 * 用 manager/app.ts 的 buildManager() 起真实应用：认证钩子是真实的那一套，只把「按 id 找用户」换成固定结果。
 */
function stubUser(role: UserRole): User {
  const isAdmin = role === UserRole.ADMIN;

  return {
    id: isAdmin ? 1 : 2,
    username: isAdmin ? 'root' : 'bob',
    password: 'not-a-real-password-hash',
    email: null,
    role,
    status: UserStatus.ACTIVE,
    credits: 0,
    api_key: null,
    webhook_url: null,
    created_at: new Date(),
    updated_at: new Date(),
  };
}

function getMetrics(app: FastifyInstance, as?: User) {
  const headers: Record<string, string> = {};
  if (as) {
    headers.authorization = `Bearer ${generateToken({ id: as.id, username: as.username, role: as.role })}`;
  }
  return app.inject({ method: 'GET', url: '/api/health/metrics', headers });
}

describe('GET /api/health/metrics 的管理员校验', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildManager();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('未登录 → 401', async () => {
    const res = await getMetrics(app);

    expect(res.statusCode).toBe(401);
    expect(res.json().success).toBe(false);
  });

  it('已知坏样本：普通用户 → 403（以前能读到 200）', async () => {
    const bob = stubUser(UserRole.USER);
    vi.spyOn(UserModel, 'findById').mockResolvedValue(bob);

    const res = await getMetrics(app, bob);

    expect(res.statusCode).toBe(403);
    expect(res.json()).toEqual({ success: false, error: '需要管理员权限' });
  });

  it('管理员 → 200，响应体形状不变', async () => {
    const root = stubUser(UserRole.ADMIN);
    vi.spyOn(UserModel, 'findById').mockResolvedValue(root);

    const res = await getMetrics(app, root);

    expect(res.statusCode).toBe(200);
    // 键和值的类型都钉死：收紧权限不能顺带改掉响应体
    expect(res.json()).toEqual({
      timestamp: expect.any(String),
      uptime: expect.any(Number),
      memory: {
        rss: expect.any(Number),
        heapUsed: expect.any(Number),
        heapTotal: expect.any(Number),
        external: expect.any(Number),
      },
      sessions: { active: expect.any(Number), total: expect.any(Number) },
      machines: { registered: expect.any(Number), online: expect.any(Number) },
      websocket: { activeConnections: expect.any(Number) },
    });
  });
});
