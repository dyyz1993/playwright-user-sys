/**
 * 导出接口文档到 admin-ui/openapi.json（供 openapi-typescript 生成前端类型）。
 *
 * 用法（admin-ui/package.json 的 gen:api）：pnpm --dir .. exec tsx scripts/export-openapi.ts
 * 环境变量与 CI 单测步骤相同：NODE_ENV=test、DB_TYPE=sqlite、JWT_SECRET、ADMIN_PASSWORD；
 * 缺失时在脚本里补测试缺省值，保证在没有数据库服务的环境里也能跑完（不监听端口、不连外部服务）。
 *
 * 产物必须不随环境变化（除了 servers 里来自 env.HOST / env.PORT 的固定值）：
 * NODE_ENV=test 下 /api/admin/test/* 也会被注册（test.routes.ts 只在生产模式跳过），
 * 会在写文件前按路径前缀剔除，否则和生产 /docs/json 不一致，「重新生成后 git diff 为空」就不成立。
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** 造数接口的路径前缀（admin-api/test.routes.ts） */
const TEST_PATH_PREFIX = '/api/admin/test/';

type SpecWithPathMap = { paths?: Record<string, unknown> };

/** 从 spec.paths 里剔除 /api/admin/test/* 造数接口，其余键与顺序原样保留（导出脚本与单测共用） */
export function removeTestEndpoints(spec: SpecWithPathMap): SpecWithPathMap {
  const paths = spec.paths ?? {};
  const kept = Object.fromEntries(Object.entries(paths).filter(([p]) => !p.startsWith(TEST_PATH_PREFIX)));
  return { ...spec, paths: kept };
}

async function main(): Promise<void> {
  // env schema 在模块加载时校验，所以要先补齐缺省值再动态 import 应用
  process.env.NODE_ENV ??= 'test';
  process.env.DB_TYPE ??= 'sqlite';
  process.env.JWT_SECRET ??= 'test_secret_key_for_testing_only_do_not_use_in_production';
  process.env.ADMIN_PASSWORD ??= 'test-admin-password-for-github-ci';

  const { buildManager } = await import('../src/manager/app.js');

  const here = path.dirname(fileURLToPath(import.meta.url));
  const outFile = path.resolve(here, '..', 'admin-ui', 'openapi.json');

  const app = await buildManager();
  try {
    await app.ready();
    const spec = removeTestEndpoints(app.swagger() as SpecWithPathMap);
    const pathCount = Object.keys(spec.paths ?? {}).length;
    if (pathCount === 0) {
      throw new Error('导出的接口文档里没有任何路径，疑似构建应用失败，拒绝写文件');
    }
    fs.mkdirSync(path.dirname(outFile), { recursive: true });
    fs.writeFileSync(outFile, `${JSON.stringify(spec, null, 2)}\n`, 'utf8');
    console.log(`已导出 ${pathCount} 个路径到 ${path.relative(process.cwd(), outFile)}`);
  } finally {
    await app.close();
  }
  // 应用里可能残留让事件循环不退出的句柄，导出完成后直接退出
  process.exit(0);
}

/** 只在直接执行（tsx scripts/export-openapi.ts）时跑导出；被单测 import 时不做任何事 */
function isDirectExecution(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    return fs.realpathSync(path.resolve(entry)) === fs.realpathSync(fileURLToPath(import.meta.url));
  } catch {
    return false;
  }
}

if (isDirectExecution()) {
  await main();
}
