import { describe, it, expect } from 'vitest';
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { resolveViewsDir } from '../../../utils/paths.js';

/**
 * 模板（src/views）不参与编译：源码布局在 <root>/src/views，镜像里在 /app/src/views；
 * 而路由模块的 __dirname 会从 <root>/src/routes 变成 /app/dist/routes。
 * 单测跑在源码布局上，直接请求路由看不出问题，所以这个纯函数要单独测。
 */
describe('resolveViewsDir - 按运行时布局解析模板目录', () => {
  it('源码布局：<root>/src/routes → <root>/src/views', () => {
    expect(resolveViewsDir(path.join('/repo', 'src', 'routes'))).toBe(path.join('/repo', 'src', 'views'));
  });

  it('产物布局（镜像）：/app/dist/routes → /app/src/views，不是不存在的 /app/dist/views', () => {
    const viewsDir = resolveViewsDir(path.join('/app', 'dist', 'routes'));

    expect(viewsDir).toBe(path.join('/app', 'src', 'views'));
    expect(viewsDir).not.toBe(path.join('/app', 'dist', 'views'));
  });

  it('路由模块的真实目录（单测里是源码布局）：解析出来的 demo.ejs 存在', () => {
    const routesDir = path.resolve(process.cwd(), 'src', 'routes');

    expect(existsSync(path.join(resolveViewsDir(routesDir), 'pages', 'demo.ejs'))).toBe(true);
  });

  it('按镜像的目录结构在磁盘上搭一份：模块在 dist/routes、模板只在 src/views，也找得到', () => {
    // <tmp>/app/dist/routes                 ← 模块目录（镜像里的 __dirname）
    // <tmp>/app/src/views/pages/demo.ejs    ← 模板（镜像只把它拷到这里）
    const appRoot = mkdtempSync(path.join(tmpdir(), 'views-dir-'));
    try {
      const moduleDir = path.join(appRoot, 'dist', 'routes');
      mkdirSync(moduleDir, { recursive: true });
      mkdirSync(path.join(appRoot, 'src', 'views', 'pages'), { recursive: true });
      writeFileSync(path.join(appRoot, 'src', 'views', 'pages', 'demo.ejs'), '<html></html>');

      expect(existsSync(path.join(resolveViewsDir(moduleDir), 'pages', 'demo.ejs'))).toBe(true);
      // 老写法取模块目录的上一级：在镜像布局下找不到模板
      expect(existsSync(path.join(moduleDir, '..', 'views', 'pages', 'demo.ejs'))).toBe(false);
    } finally {
      rmSync(appRoot, { recursive: true, force: true });
    }
  });
});
