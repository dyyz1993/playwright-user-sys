import { describe, it, expect } from 'vitest';
import { readFileSync, readdirSync, statSync } from 'fs';
import { join, relative } from 'path';

/**
 * 动态拼出直接导入语句的字面量，避免守卫测试文件自己命中下面的扫描。
 */
const DIRECT_IMPORT = ['from ', "'zod-to-json-schema'"].join('');

const SRC_DIR = join(process.cwd(), 'src');
const ROUTES_DIR = join(SRC_DIR, 'routes');

/** 12 个路由文件，以及各自应使用的相对导入路径（routes/ 一层、admin-api/ 两层） */
const ROUTE_FILES: Array<[string, string]> = [
  ['admin-api-auth.routes.ts', '../utils/json-schema.js'],
  ['admin-machine-api.routes.ts', '../utils/json-schema.js'],
  ['auth.routes.ts', '../utils/json-schema.js'],
  ['file.routes.ts', '../utils/json-schema.js'],
  ['machine.routes.ts', '../utils/json-schema.js'],
  ['session.routes.ts', '../utils/json-schema.js'],
  ['user.routes.ts', '../utils/json-schema.js'],
  ['admin-api/machine.routes.ts', '../../utils/json-schema.js'],
  ['admin-api/operation-log.routes.ts', '../../utils/json-schema.js'],
  ['admin-api/session.routes.ts', '../../utils/json-schema.js'],
  ['admin-api/storage.routes.ts', '../../utils/json-schema.js'],
  ['admin-api/user.routes.ts', '../../utils/json-schema.js'],
];

/** 唯一允许直接导入原库的 4 个文件（统一出口本身、入参 schema 出口、两个用原库做对照的测试） */
const ALLOWED_IMPORTERS = [
  'schemas/route-schema.ts',
  'tests/unit/schemas/admin-api.schema.test.ts',
  'tests/unit/schemas/session-request-schema.test.ts',
  'utils/json-schema.ts',
];

function* walkTsFiles(dir: string): Generator<string> {
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) yield* walkTsFiles(full);
    else if (entry.endsWith('.ts')) yield full;
  }
}

describe('zod-to-json-schema 导入边界', () => {
  it('src/ 下只有 4 个文件允许直接导入 zod-to-json-schema', () => {
    const importers = [...walkTsFiles(SRC_DIR)]
      .filter((file) => readFileSync(file, 'utf8').includes(DIRECT_IMPORT))
      .map((file) => relative(SRC_DIR, file).split('\\').join('/'))
      .sort();

    expect(importers).toEqual([...ALLOWED_IMPORTERS].sort());
  });

  it('12 个路由文件统一从 src/utils/json-schema 导入，且用相对路径', () => {
    for (const [rel, expectedImport] of ROUTE_FILES) {
      const content = readFileSync(join(ROUTES_DIR, rel), 'utf8');
      expect(content, `${rel} 仍直接导入原库`).not.toContain(DIRECT_IMPORT);
      expect(content, `${rel} 未从统一出口导入`).toContain(`from '${expectedImport}'`);
    }
  });

  it('路由文件不允许用 @utils/ 别名（两份 vitest 配置都解析不了，会成片 Failed to resolve import）', () => {
    for (const [rel] of ROUTE_FILES) {
      const content = readFileSync(join(ROUTES_DIR, rel), 'utf8');
      expect(content, rel).not.toMatch(/from '@utils\//);
    }
  });
});
