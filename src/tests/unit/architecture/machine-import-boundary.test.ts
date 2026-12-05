import { describe, it, expect } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * 机器端是独立进程：裸机（systemd / launchd）或容器里通常只配机器端自己的环境变量。
 * 管理端配置在模块加载时就校验 ADMIN_PASSWORD / JWT_SECRET（src/config/env.ts），
 * 所以机器端的运行时 import 图里一旦被带进管理端模块，只给机器端变量的部署就起不来（issue #73）。
 *
 * 这里从机器端入口出发走 import 图（含别名、动态 import、require），撞到管理端模块就把整条链打出来。
 * 真实启动的验证见 tests/unit/machine/bare-startup.test.ts。
 */

const ROOT = path.resolve(__dirname, '../../../..');
const SRC = path.join(ROOT, 'src');
const MACHINE_ENTRY = path.join(SRC, 'machine/server.ts');

/** tsconfig.json 里的 paths（`@/` 单独处理） */
const ALIASES: ReadonlyArray<readonly [prefix: string, target: string]> = [
  ['@shared/', 'src/shared/'],
  ['@manager/', 'src/manager/'],
  ['@machine/', 'src/machine/'],
  ['@schemas/', 'src/schemas/'],
];

/** 机器端不允许加载的模块（相对 src/；以 / 结尾的按目录匹配） */
const MANAGER_ONLY: ReadonlyArray<readonly [pathInSrc: string, why: string]> = [
  ['config/index.ts', '管理端配置：加载时读取并校验管理端环境变量'],
  ['config/env.ts', '管理端环境变量校验（ADMIN_PASSWORD / JWT_SECRET）'],
  ['utils/auth.ts', '管理端 JWT 签发与校验'],
  ['models/', '管理端数据库'],
  ['controllers/', '管理端 HTTP'],
  ['routes/', '管理端 HTTP'],
  ['plugins/', '管理端 Fastify 插件'],
  ['middlewares/', '管理端 HTTP'],
  ['services/', '管理端业务（含 manager 侧的 gRPC 客户端）'],
  ['manager/', '管理端入口'],
  ['sdk/', '给调用方用的客户端 SDK'],
  ['server.ts', '管理端入口'],
];

function toPosix(filePath: string): string {
  return filePath.split(path.sep).join('/');
}

function resolveImport(fromFile: string, specifier: string): string | null {
  let base: string;
  if (specifier.startsWith('.')) {
    base = path.resolve(path.dirname(fromFile), specifier);
  } else if (specifier.startsWith('@/')) {
    base = path.join(SRC, specifier.slice(2));
  } else {
    const alias = ALIASES.find(([prefix]) => specifier.startsWith(prefix));
    if (!alias) return null; // 第三方包
    base = path.join(ROOT, alias[1], specifier.slice(alias[0].length));
  }

  // 源码里的相对 import 带 .js 后缀（编译产物才是 .js）；proto / 模板等资源不是代码，不跟进
  const withoutExt = base.replace(/\.(js|mjs|cjs)$/, '');
  for (const candidate of [`${withoutExt}.ts`, `${withoutExt}.tsx`, withoutExt, path.join(withoutExt, 'index.ts')]) {
    if (fs.existsSync(candidate) && fs.statSync(candidate).isFile()) {
      return /\.tsx?$/.test(candidate) ? candidate : null;
    }
  }
  return null;
}

/** import / export ... from 的说明符部分：默认导入或命名空间导入，可选花括号里的具名导入（整体不捕获分组） */
const CLAUSE = String.raw`(?:(?:\*(?:[ \t]*as[ \t]+[\w$]+)?|[\w$]+)[ \t]*,?[ \t]*)?(?:\{[^}]*\})?`;

/**
 * 运行时真正会执行的 import。
 * `import type` 和说明符全是 `type` 的 import 编译后会被擦除，不算依赖。
 */
function runtimeImports(file: string): string[] {
  const code = fs
    .readFileSync(file, 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^[ \t]*\/\/.*$/gm, '');
  const specifiers: string[] = [];

  const withClause = new RegExp(
    String.raw`(?:^|[\n;])[ \t]*(?:import|export)[ \t]+(type[ \t]+)?(` +
      CLAUSE +
      String.raw`)[ \t]*from[ \t]*['"]([^'"]+)['"]`,
    'g'
  );
  let match: RegExpExecArray | null;
  while ((match = withClause.exec(code)) !== null) {
    const typeKeyword = Boolean(match[1]);
    const clause = match[2];
    const specifier = match[3];
    if (!isTypeOnly(typeKeyword, clause)) {
      specifiers.push(specifier);
    }
  }

  const sideEffect = /(?:^|[\n;])[ \t]*import[ \t]*['"]([^'"]+)['"]/g;
  while ((match = sideEffect.exec(code)) !== null) {
    specifiers.push(match[1]);
  }

  const dynamic = /\b(?:import|require)[ \t]*\([ \t]*['"]([^'"]+)['"][ \t]*\)/g;
  while ((match = dynamic.exec(code)) !== null) {
    specifiers.push(match[1]);
  }

  return specifiers;
}

/** 子句是不是"只有类型"：带 type 关键字，或者花括号里的说明符都带 type 前缀且没有默认 / 命名空间导入 */
function isTypeOnly(hasTypeKeyword: boolean, clause: string): boolean {
  if (hasTypeKeyword) return true;
  const braceStart = clause.indexOf('{');
  const defaultPart = braceStart === -1 ? clause : clause.slice(0, braceStart);
  const braces = braceStart === -1 ? '' : clause.slice(braceStart);
  const named = braces
    .replace(/[{}]/g, '')
    .split(',')
    .map((specifier) => specifier.trim())
    .filter((specifier) => specifier !== '' && !/^type\s/.test(specifier));
  return defaultPart.replace(/,/g, '').trim() === '' && named.length === 0;
}

/** 从入口出发走 import 图，返回"文件 → 第一个到达它的文件"（入口的值是 null） */
function walk(entry: string): Map<string, string | null> {
  const reached = new Map<string, string | null>();
  const queue: string[] = [entry];
  reached.set(entry, null);
  while (queue.length > 0) {
    const file = queue.shift() as string;
    for (const specifier of runtimeImports(file)) {
      const resolved = resolveImport(file, specifier);
      if (!resolved || reached.has(resolved)) continue;
      reached.set(resolved, file);
      queue.push(resolved);
    }
  }
  return reached;
}

/** 从入口到 file 的完整链路 */
function chainTo(reached: Map<string, string | null>, file: string): string[] {
  const chain: string[] = [];
  let cursor: string | null = file;
  while (cursor !== null) {
    chain.unshift(toPosix(path.relative(ROOT, cursor)));
    cursor = reached.get(cursor) ?? null;
  }
  return chain;
}

describe('机器端入口的 import 边界', () => {
  const reached = walk(MACHINE_ENTRY);
  const reachedFiles = [...reached.keys()].map((file) => toPosix(path.relative(ROOT, file)));

  it('import 图走得通：别名、.js 后缀、动态 import、type-only 都认得（否则下面的断言就是空过）', () => {
    // 已知坏样本：解析器若不认 `@shared/` 别名、`.js` 后缀或动态 import，这些必经模块就不会出现在可达集合里
    for (const mustReach of [
      'src/shared/utils/logger.ts', // server.ts：相对路径 + .js 后缀
      'src/machine/config.ts', // machine/app.ts：相对路径
      'src/machine/services/file.service.ts', // machine/app.ts：动态 import
      'src/shared/utils/validation.ts', // machine/grpc/launch-request.schema.ts：@shared/ 别名
    ]) {
      expect(reachedFiles, mustReach).toContain(mustReach);
    }
    expect(reachedFiles.length).toBeGreaterThan(40);

    // type-only 的说明符：isTypeOnly 对每种写法的判断
    const typeOnly = (clause: string) => isTypeOnly(false, clause);
    expect(typeOnly('{ type Foo }')).toBe(true);
    expect(typeOnly('Foo')).toBe(false);
    expect(typeOnly('* as Foo')).toBe(false);
    expect(typeOnly('{ Foo }')).toBe(false);
    expect(typeOnly('{ type Foo, Bar }')).toBe(false);
    expect(isTypeOnly(true, '{ Foo }')).toBe(true);
  });

  it('运行时 import 图里没有管理端模块（机器端只配自己的环境变量也要能启动）', () => {
    const violations: string[] = [];
    for (const file of reached.keys()) {
      const rel = toPosix(path.relative(SRC, file));
      const rule = MANAGER_ONLY.find(([pathInSrc]) =>
        pathInSrc.endsWith('/') ? rel.startsWith(pathInSrc) : rel === pathInSrc
      );
      if (!rule) continue;
      violations.push(`${rule[1]}\n      ${chainTo(reached, file).join('\n      → ')}`);
    }
    expect(violations, violations.join('\n')).toEqual([]);
  });
});
