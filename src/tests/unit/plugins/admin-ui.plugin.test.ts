import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import adminUiPlugin, { ADMIN_UI_CSP } from '../../../plugins/admin-ui.plugin.js';
import { buildManager } from '../../../manager/app.js';

// graceful-shutdown 全局只能装一次进程信号处理器，它和这里要测的静态托管无关
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

/**
 * 管理后台前端静态托管插件（任务 B-06，规格见 07 第 5 节末尾的 5 条行为验证）。
 *
 * 前三条用「注入临时产物目录」的独立应用验证：不依赖仓库里有没有前端构建产物；
 * 第四条（CSP 不外溢）必须用 buildManager() 起真实应用再 inject：它取决于插件怎么注册，桩不出来。
 */
describe('admin-ui 静态托管插件', () => {
  let fixtureDir: string;

  beforeAll(() => {
    fixtureDir = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-ui-dist-'));
    fs.writeFileSync(
      path.join(fixtureDir, 'index.html'),
      '<!doctype html><html lang="zh-CN"><body>admin-ui-test-entry</body></html>'
    );
    fs.mkdirSync(path.join(fixtureDir, 'assets'));
    fs.writeFileSync(path.join(fixtureDir, 'assets', 'app.1a2b3c.js'), 'console.log("asset");');
  });

  afterAll(() => {
    fs.rmSync(fixtureDir, { recursive: true, force: true });
  });

  async function buildStandalone(opts: { distDir?: string; basePath?: string } = {}): Promise<FastifyInstance> {
    const app = Fastify();
    await app.register(adminUiPlugin, opts);
    await app.ready();
    return app;
  }

  describe('行为验证 1-3：入口页、单页回退、资源 404（注入临时产物目录）', () => {
    it('GET /console/ 返回 index.html：200、text/html、CSP 头、Cache-Control: no-cache', async () => {
      const app = await buildStandalone({ distDir: fixtureDir });
      try {
        const res = await app.inject({ method: 'GET', url: '/console/' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toContain('text/html');
        expect(res.headers['cache-control']).toBe('no-cache');
        expect(res.headers['content-security-policy']).toBe(ADMIN_UI_CSP);
        expect(res.body).toContain('admin-ui-test-entry');
      } finally {
        await app.close();
      }
    });

    it('单页应用回退：GET /console/users（不存在的前端路由路径）同样返回 index.html', async () => {
      const app = await buildStandalone({ distDir: fixtureDir });
      try {
        const res = await app.inject({ method: 'GET', url: '/console/users' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['content-type']).toContain('text/html');
        expect(res.headers['cache-control']).toBe('no-cache');
        expect(res.headers['content-security-policy']).toBe(ADMIN_UI_CSP);
        expect(res.body).toContain('admin-ui-test-entry');
      } finally {
        await app.close();
      }
    });

    it('资源文件不存在就老实返回 404：GET /console/assets/no-such-file.js', async () => {
      const app = await buildStandalone({ distDir: fixtureDir });
      try {
        const res = await app.inject({ method: 'GET', url: '/console/assets/no-such-file.js' });
        expect(res.statusCode).toBe(404);
        // 不能把 HTML 当成 js/css 发出去
        expect(res.headers['content-type']).not.toContain('text/html');
      } finally {
        await app.close();
      }
    });

    it('带内容哈希的静态文件永久缓存；前缀可以经 ADMIN_UI_BASE_PATH 改变', async () => {
      const app = await buildStandalone({ distDir: fixtureDir, basePath: '/admin/' });
      try {
        const res = await app.inject({ method: 'GET', url: '/admin/assets/app.1a2b3c.js' });
        expect(res.statusCode).toBe(200);
        expect(res.headers['cache-control']).toBe('public, max-age=31536000, immutable');
        expect(res.body).toContain('console.log');
      } finally {
        await app.close();
      }
    });

    it('行为验证 5：产物目录不存在时只打一条告警，服务照常启动', async () => {
      const missing = path.join(os.tmpdir(), 'admin-ui-not-exists-for-test');
      const app = Fastify();
      const warnSpy = vi.spyOn(app.log, 'warn');
      await app.register(adminUiPlugin, { distDir: missing });
      await app.ready();
      expect(warnSpy).toHaveBeenCalledTimes(1);
      expect(String(warnSpy.mock.calls[0]?.[0])).toContain(path.join(missing, 'index.html'));
      // 跳过托管：/console/ 没有路由，回 404
      const res = await app.inject({ method: 'GET', url: '/console/' });
      expect(res.statusCode).toBe(404);
      await app.close();
    });
  });

  describe('行为验证 4（真实应用）：CSP 只给新后台的 HTML，不影响 /docs 与查看器', () => {
    let app: FastifyInstance;

    beforeAll(async () => {
      app = await buildManager();
      await app.ready();
    });

    afterAll(async () => {
      await app.close();
    });

    it('GET /console/ 带新后台 CSP（覆盖 helmet 的默认 CSP）', async () => {
      const res = await app.inject({ method: 'GET', url: '/console/' });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.headers['cache-control']).toBe('no-cache');
      const csp = String(res.headers['content-security-policy']);
      expect(csp).toBe(ADMIN_UI_CSP);
    });

    it.each(['/docs', '/chrome-viewer/index.html'])('%s 的响应头里没有新后台的 CSP', async (url) => {
      const res = await app.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(200);
      const csp = String(res.headers['content-security-policy'] ?? '');
      // helmet 自己的 CSP 还在（不含新后台 CSP 的特征指令），但绝不是 ADMIN_UI_CSP
      expect(csp).not.toContain("frame-ancestors 'none'");
      expect(csp).not.toBe(ADMIN_UI_CSP);
    });
  });
});
