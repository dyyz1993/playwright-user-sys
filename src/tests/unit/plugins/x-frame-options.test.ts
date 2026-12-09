import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildManager } from '../../../manager/app.js';

// 这个插件全局只能注册一次（装的是 process 信号处理器），同一个进程里第二次起应用会直接抛错；
// 它管的是进程退出流程，和这里测的响应头无关
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

/**
 * /demo 桌面端把 /browser-viewer/index.html 放在同源 iframe 里显示，管理后台的「实时画面」面板把
 * /chrome-viewer/index.html 放进同源 iframe，而 helmet 给所有响应加的是 X-Frame-Options: DENY：
 * 这两组查看器路径要改成 SAMEORIGIN，其它路由一律保持 DENY。
 * （Chromium 实测：现在没被拦是因为 CSP 里 helmet 默认带的 frame-ancestors 'self' 优先级更高，不能指望它一直在。）
 * 用 manager/app.ts 的 buildManager() 起真实应用再 inject 请求：这个响应头取决于插件怎么注册，桩不出来。
 */
describe('X-Frame-Options：只对 /browser-viewer/* 与 /chrome-viewer/* 放宽成同源可嵌入', () => {
  let app: FastifyInstance;

  beforeAll(async () => {
    app = await buildManager();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  it('已知坏样本：两个查看器静态目录要能在同源 iframe 里显示 → SAMEORIGIN', async () => {
    for (const url of [
      '/browser-viewer/index.html',
      '/browser-viewer/browser-viewer.js',
      '/chrome-viewer/index.html',
    ]) {
      const res = await app.inject({ method: 'GET', url });

      expect(res.statusCode, url).toBe(200);
      expect(res.headers['x-frame-options'], url).toBe('SAMEORIGIN');
    }
  });

  // 其它路由一律保持 DENY：以后有人把放宽范围扩大，这里会红
  it.each([
    ['demo 页本身', '/demo', 200],
    ['管理后台前端路由（/admin/*，产物缺失时 404）', '/admin/', null],
    ['健康检查', '/health', null],
    ['系统指标接口', '/api/health/metrics', null],
    ['不存在的接口路径', '/api/health', 404],
    ['public 静态文件', '/public/test-interactive.html', 200],
  ])('%s 仍然是 DENY', async (_label, url, statusCode) => {
    const res = await app.inject({ method: 'GET', url });

    // 先确认请求确实走到了对应的路由，不是某个不相干的报错响应
    if (statusCode !== null) {
      expect(res.statusCode, url).toBe(statusCode);
    }
    expect(res.headers['x-frame-options'], url).toBe('DENY');
  });
});
