import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const projectRoot = path.resolve(__dirname, '../../../..');
const routesDir = path.join(projectRoot, 'src/routes');

interface AuthRouteInfo {
  file: string;
  line: number;
  hook: 'onRequest' | 'preHandler';
  middleware: string;
  routePath: string;
}

interface ConsoleRouteInfo {
  file: string;
  method: string;
  routePath: string;
  hook: 'onRequest' | 'preHandler' | null;
  hasAuth: boolean;
}

function getFileKey(filePath: string, routesDir: string): string {
  const relative = path.relative(routesDir, filePath);
  return relative;
}

function extractAuthRoutes(filePath: string): AuthRouteInfo[] {
  const content = fs.readFileSync(filePath, 'utf-8');
  const lines = content.split('\n');
  const results: AuthRouteInfo[] = [];

  let currentPath = '';
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const routeMatch = line.match(/fastify\.(get|post|put|delete|patch|all|head|options)\s*\(\s*['"`]([^'"`\s]+)/);
    if (routeMatch) {
      currentPath = routeMatch[2];
    }

    const hookMatch = line.match(/(onRequest|preHandler)\s*:\s*\[/);
    if (hookMatch) {
      const hook = hookMatch[1] as 'onRequest' | 'preHandler';
      const restOfLine = line.slice(hookMatch.index! + hookMatch[0].length);
      const closingIdx = restOfLine.indexOf(']');
      const middlewareSection = closingIdx >= 0 ? restOfLine.slice(0, closingIdx) : '';

      const hasAuth =
        middlewareSection.includes('verifyJWT') ||
        middlewareSection.includes('verifyApiKey') ||
        middlewareSection.includes('verifyAdmin') ||
        middlewareSection.includes('verifyJWTOrApiKey') ||
        middlewareSection.includes('authenticate');

      if (hasAuth) {
        results.push({
          file: getFileKey(filePath, routesDir),
          line: i + 1,
          hook,
          middleware: middlewareSection.trim(),
          routePath: currentPath,
        });
      }
    }
  }

  return results;
}

function getAllRouteFiles(): string[] {
  const files: string[] = [];
  const entries = fs.readdirSync(routesDir, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(routesDir, entry.name);
    if (entry.isFile() && entry.name.endsWith('.ts')) {
      files.push(fullPath);
    } else if (
      entry.isDirectory() &&
      (entry.name === 'admin-api' || entry.name === 'admin' || entry.name === 'console-api')
    ) {
      const subEntries = fs.readdirSync(fullPath, { withFileTypes: true });
      for (const sub of subEntries) {
        if (sub.isFile() && sub.name.endsWith('.ts')) {
          files.push(path.join(fullPath, sub.name));
        }
      }
    }
  }
  return files;
}

const allRoutes = getAllRouteFiles().flatMap(extractAuthRoutes);
const onRequestRoutes = allRoutes.filter((r) => r.hook === 'onRequest');
const preHandlerRoutes = allRoutes.filter((r) => r.hook === 'preHandler');

const ROUTE_CALL_RE = /fastify\.(get|post|put|delete|patch|all|head|options)\s*\(\s*['"`]([^'"`\s]+)['"`]/g;

/**
 * 抽出 console-api 路由文件里的每一条路由：方法、路径、鉴权钩子。
 * 与 extractAuthRoutes 不同，它收集所有路由声明（含公开路由）；
 * 路径可能写在调用的下一行，所以按整份源码做全局匹配，
 * 每条路由的范围到下一条路由声明为止，中间件数组允许跨行。
 */
function extractConsoleRoutes(filePath: string): ConsoleRouteInfo[] {
  const content = fs.readFileSync(filePath, 'utf-8');
  const fileKey = getFileKey(filePath, routesDir);
  const results: ConsoleRouteInfo[] = [];

  const matches = Array.from(content.matchAll(ROUTE_CALL_RE));
  for (let i = 0; i < matches.length; i++) {
    const match = matches[i]!;
    const sectionEnd = i + 1 < matches.length ? matches[i + 1]!.index! : content.length;
    const section = content.slice(match.index!, sectionEnd);

    let hook: 'onRequest' | 'preHandler' | null = null;
    let hasAuth = false;
    const hookRe = /(onRequest|preHandler)\s*:\s*\[([\s\S]*?)\]/g;
    let hookMatch: RegExpExecArray | null;
    while ((hookMatch = hookRe.exec(section)) !== null) {
      const middlewareSection = hookMatch[2] ?? '';
      const hasThisAuth =
        middlewareSection.includes('verifyJWT') ||
        middlewareSection.includes('verifyApiKey') ||
        middlewareSection.includes('verifyAdmin') ||
        middlewareSection.includes('verifyJWTOrApiKey') ||
        middlewareSection.includes('authenticate');
      hook = hookMatch[1] as 'onRequest' | 'preHandler';
      if (hasThisAuth) hasAuth = true;
    }

    results.push({
      file: fileKey,
      method: match[1]!.toUpperCase(),
      routePath: match[2]!,
      hook,
      hasAuth,
    });
  }
  return results;
}

describe('Auth Hook Consistency', () => {
  it('should find auth-protected routes', () => {
    expect(allRoutes.length).toBeGreaterThan(0);
  });

  it('should use onRequest for legacy route files (user, file, session, machine, auth, index)', () => {
    const legacyFiles = [
      'user.routes.ts',
      'file.routes.ts',
      'session.routes.ts',
      'machine.routes.ts',
      'auth.routes.ts',
      'index.ts',
    ];

    for (const route of onRequestRoutes) {
      if (legacyFiles.includes(route.file)) {
        expect(route.hook).toBe('onRequest');
      }
    }

    const legacyAuthRoutes = onRequestRoutes.filter((r) => legacyFiles.includes(r.file));
    expect(legacyAuthRoutes.length).toBeGreaterThan(0);
  });

  it('should have zero auth routes using preHandler', () => {
    expect(preHandlerRoutes.length).toBe(0);
  });

  it('旧后台页面路由已随 F-13 删除：admin/ 目录只剩 /viewer 跳转，没有页面路由的鉴权钩子', () => {
    const adminDir = path.join(routesDir, 'admin');
    expect(fs.existsSync(adminDir)).toBe(true);
    const files = fs
      .readdirSync(adminDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
      .map((entry) => entry.name);
    // 旧页面路由（dashboard / user-pages / machine-pages / session-pages / logs / credits /
    // profile / utility-pages / debug）与聚合它们的 admin.routes.ts 都删了；require-admin、
    // invalid-input 是它们专用的，也没了。别让页面路由悄悄长回来。
    expect(files).toEqual(['auth.routes.ts']);

    // 幸存的 auth.routes.ts 只声明 /viewer 一条跳转：不需要登录态，鉴权钩子计数为 0
    const adminAuthRoutes = allRoutes.filter((r) => r.file.startsWith('admin/'));
    expect(adminAuthRoutes.length).toBe(0);
    const content = fs.readFileSync(path.join(adminDir, 'auth.routes.ts'), 'utf-8');
    expect(content).not.toMatch(/\/admin\/(login|logout|users|sessions|machines|logs|credits|profile|storage|files)/);
  });

  it('should document that all auth routes now use onRequest (zero preHandler)', () => {
    expect(preHandlerRoutes.length).toBe(0);
  });

  it('should have consistent auth middleware in admin-api routes using createAuthenticate', () => {
    const adminApiRoutes = preHandlerRoutes.filter(
      (r) => r.file.startsWith('admin-api/') || r.file === 'admin-machine-api.routes.ts'
    );

    for (const route of adminApiRoutes) {
      expect(route.middleware).toContain('authenticate');
    }
  });

  it('all auth middlewares should reference verifyJWT or its wrapper', () => {
    for (const route of allRoutes) {
      const hasVerify =
        route.middleware.includes('verifyJWT') ||
        route.middleware.includes('verifyApiKey') ||
        route.middleware.includes('verifyJWTOrApiKey') ||
        route.middleware.includes('authenticate');
      expect(hasVerify).toBe(true);
    }
  });
});

describe('console-api routes（新后台接口目录）', () => {
  const consoleDir = path.join(routesDir, 'console-api');

  // console-api 下的公开路由白名单（按「方法 路径」）：登录 / 登出不需要登录，运行时配置是公开接口
  const CONSOLE_API_PUBLIC_ROUTES = new Set(['POST /api/auth/session', 'DELETE /api/auth/session', 'GET /api/config']);

  function consoleRouteFiles(): string[] {
    return fs
      .readdirSync(consoleDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith('.ts'))
      .map((entry) => entry.name);
  }

  it('should actually scan route files under console-api (guard against vacuous pass)', () => {
    expect(fs.existsSync(consoleDir)).toBe(true);
    const files = consoleRouteFiles();
    expect(files).toContain('auth.routes.ts');
    const routes = files.flatMap((f) => extractConsoleRoutes(path.join(consoleDir, f)));
    expect(routes.length).toBeGreaterThan(0);
    // 登录 / 登出两条是已知的公开路由：它们确实被扫了出来
    const declared = new Set(routes.map((r) => `${r.method} ${r.routePath}`));
    expect(declared.has('POST /api/auth/session')).toBe(true);
    expect(declared.has('DELETE /api/auth/session')).toBe(true);
  });

  it('should keep every non-public console-api route behind an onRequest auth hook', () => {
    expect(fs.existsSync(consoleDir)).toBe(true);
    const files = consoleRouteFiles();

    for (const f of files) {
      for (const route of extractConsoleRoutes(path.join(consoleDir, f))) {
        const key = `${route.method} ${route.routePath}`;
        if (CONSOLE_API_PUBLIC_ROUTES.has(key)) continue;
        expect(route.hasAuth, `${key}（${f}）不在公开路由白名单里，必须带鉴权钩子`).toBe(true);
        expect(route.hook, `${key}（${f}）的鉴权要写在 onRequest 里，不要用 preHandler`).toBe('onRequest');
      }
    }
  });
});
