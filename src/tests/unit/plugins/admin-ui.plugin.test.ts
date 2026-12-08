import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import swagger from '@fastify/swagger';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import adminUiPlugin, { ADMIN_UI_CSP, resolveDefaultAdminUiDistDir } from '../../../plugins/admin-ui.plugin.js';
import { env } from '../../../config/env.js';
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

    it('产物存在时 SPA 回退路由不进入 Swagger/OpenAPI 文档（不污染接口契约）', async () => {
      expect(fs.existsSync(path.join(fixtureDir, 'index.html'))).toBe(true);

      const app = Fastify();
      await app.register(swagger, {
        openapi: { info: { title: 'admin-ui-swagger-test', version: '1.0.0' } },
      });
      await app.register(adminUiPlugin, { distDir: fixtureDir });
      app.get('/api/ping', async () => ({ ok: true }));
      await app.ready();

      try {
        // 先证明静态托管与 SPA 回退路由确实已注册并生效
        const entryRes = await app.inject({ method: 'GET', url: '/console/' });
        expect(entryRes.statusCode).toBe(200);
        const spaRes = await app.inject({ method: 'GET', url: '/console/users' });
        expect(spaRes.statusCode).toBe(200);

        const paths = Object.keys(app.swagger().paths ?? {});
        expect(paths).toContain('/api/ping');
        const basePrefix = env.ADMIN_UI_BASE_PATH.replace(/\/+$/, '');
        expect(paths.filter((p) => p === basePrefix || p.startsWith(`${basePrefix}/`))).toEqual([]);
      } finally {
        await app.close();
      }
    });
  });

  describe('默认产物目录解析（resolveDefaultAdminUiDistDir）', () => {
    /** 造一个模拟的插件位置：fileURLToPath 之后 dirname 再上两级应落在模拟仓根 */
    function makeMockPluginUrl(repoRoot: string): string {
      const pluginsDir = path.join(repoRoot, 'src', 'plugins');
      fs.mkdirSync(pluginsDir, { recursive: true });
      return pathToFileURL(path.join(pluginsDir, 'admin-ui.plugin.ts')).href;
    }

    it('源码仓形态（candidate 里有 package.json）：解析到 admin-ui/dist，绝不说成源码目录本身', () => {
      const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-ui-repo-'));
      try {
        const adminUiDir = path.join(repoRoot, 'admin-ui');
        fs.mkdirSync(adminUiDir, { recursive: true });
        fs.writeFileSync(path.join(adminUiDir, 'package.json'), '{}');
        // 源码模板 index.html（不是构建产物）也在源码目录里，解析结果绝不能指向它
        fs.writeFileSync(path.join(adminUiDir, 'index.html'), '<!doctype html><body>vite-dev-template</body>');

        expect(resolveDefaultAdminUiDistDir(makeMockPluginUrl(repoRoot))).toBe(path.join(adminUiDir, 'dist'));
      } finally {
        fs.rmSync(repoRoot, { recursive: true, force: true });
      }
    });

    it('生产镜像形态（candidate 里没有 package.json，只有构建产物）：直接用 candidate', () => {
      const repoRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'admin-ui-image-'));
      try {
        const adminUiDir = path.join(repoRoot, 'admin-ui');
        fs.mkdirSync(adminUiDir, { recursive: true });
        fs.writeFileSync(path.join(adminUiDir, 'index.html'), '<!doctype html><body>built-dist</body>');

        expect(resolveDefaultAdminUiDistDir(makeMockPluginUrl(repoRoot))).toBe(adminUiDir);
      } finally {
        fs.rmSync(repoRoot, { recursive: true, force: true });
      }
    });
  });

  describe('默认路径在真实应用（buildManager）里的两种形态 + 行为验证 4：CSP 不外溢', () => {
    const testFileDir = path.dirname(fileURLToPath(import.meta.url));
    const repoDistDir = path.resolve(testFileDir, '../../../..', 'admin-ui', 'dist');
    const repoDistIndex = path.join(repoDistDir, 'index.html');
    const DIST_FIXTURE = '<!doctype html><html lang="zh-CN"><body>admin-ui-dist-fixture</body></html>';

    let appWithoutDist: FastifyInstance;
    let appWithDist: FastifyInstance;
    /** 测试机 / CI 上 admin-ui/dist 不存在；本地开发若已构建过，把原有 index.html 暂存、跑完恢复 */
    let savedIndex: Buffer | null = null;
    let createdDistDir = false;

    beforeAll(async () => {
      // 形态 1：源码仓正常状态（admin-ui/dist/index.html 不存在）→ 插件跳过托管
      appWithoutDist = await buildManager();
      await appWithoutDist.ready();

      // 形态 2：真实前端构建会产出 admin-ui/dist/index.html；测试里临时造一个再起第二个应用
      createdDistDir = !fs.existsSync(repoDistDir);
      fs.mkdirSync(repoDistDir, { recursive: true });
      if (fs.existsSync(repoDistIndex)) {
        savedIndex = fs.readFileSync(repoDistIndex);
      }
      fs.writeFileSync(repoDistIndex, DIST_FIXTURE);

      appWithDist = await buildManager();
      await appWithDist.ready();
    });

    afterAll(async () => {
      await appWithoutDist.close();
      await appWithDist.close();
      if (savedIndex) {
        fs.writeFileSync(repoDistIndex, savedIndex);
        savedIndex = null;
      } else {
        fs.rmSync(repoDistIndex, { force: true });
      }
      if (createdDistDir) {
        fs.rmSync(repoDistDir, { recursive: true, force: true });
      }
    });

    it('形态 1（源码仓、无产物）：跳过托管，/console/ 与 /console/package.json 都是 404（绝不把源码目录和依赖托管出去）', async () => {
      const entry = await appWithoutDist.inject({ method: 'GET', url: '/console/' });
      expect(entry.statusCode).toBe(404);

      // wildcard:false 会把目录里每个文件 glob 成路由：若误指到源码目录，这两个都会 200
      const packageJson = await appWithoutDist.inject({ method: 'GET', url: '/console/package.json' });
      expect(packageJson.statusCode).toBe(404);
      const sourceIndex = await appWithoutDist.inject({ method: 'GET', url: '/console/index.html' });
      expect(sourceIndex.statusCode).toBe(404);
    });

    it('形态 2（产物就位）：GET /console/ 返回 dist 里的 index.html，带 CSP 与 no-cache', async () => {
      const res = await appWithDist.inject({ method: 'GET', url: '/console/' });
      expect(res.statusCode).toBe(200);
      expect(res.headers['content-type']).toContain('text/html');
      expect(res.headers['cache-control']).toBe('no-cache');
      expect(res.headers['content-security-policy']).toBe(ADMIN_UI_CSP);
      expect(res.body).toContain('admin-ui-dist-fixture');
    });

    it.each(['/docs', '/chrome-viewer/index.html'])('%s 的响应头里没有新后台的 CSP（行为验证 4）', async (url) => {
      const res = await appWithDist.inject({ method: 'GET', url });
      expect(res.statusCode, url).toBe(200);
      const csp = String(res.headers['content-security-policy'] ?? '');
      // helmet 自己的 CSP 还在（不含新后台 CSP 的特征指令），但绝不是 ADMIN_UI_CSP
      expect(csp).not.toContain("frame-ancestors 'none'");
      expect(csp).not.toBe(ADMIN_UI_CSP);
    });

    it('真实 buildManager() 在产物存在时导出的 OpenAPI 路径不含前端路由，且与无产物形态完全一致', async () => {
      expect(fs.existsSync(repoDistIndex)).toBe(true);

      const entryRes = await appWithDist.inject({ method: 'GET', url: '/console/' });
      expect(entryRes.statusCode).toBe(200);
      const spaRes = await appWithDist.inject({ method: 'GET', url: '/console/users' });
      expect(spaRes.statusCode).toBe(200);

      const pathsWithDist = Object.keys(appWithDist.swagger().paths ?? {});
      const pathsWithoutDist = Object.keys(appWithoutDist.swagger().paths ?? {});
      const basePrefix = env.ADMIN_UI_BASE_PATH.replace(/\/+$/, '');

      expect(pathsWithDist.filter((p) => p === basePrefix || p.startsWith(`${basePrefix}/`))).toEqual([]);
      expect(pathsWithDist).toEqual(pathsWithoutDist);
    });
  });
});
