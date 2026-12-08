import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

// npm script（pnpm test）保证 cwd 是 admin-ui 包根；vitest 里 import.meta.url 不是 file 协议，不能用 fileURLToPath 推路径
const SCRIPT = path.join(process.cwd(), 'scripts', 'check-no-ref.mjs');

const tempFiles: string[] = [];

function writeSample(doc: unknown): string {
  const file = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'pus-openapi-')), 'openapi.json');
  fs.writeFileSync(file, JSON.stringify(doc), 'utf8');
  tempFiles.push(file);
  return file;
}

function run(file: string): { status: number; output: string } {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT], {
      env: { ...process.env, ADMIN_UI_OPENAPI_FILE: file },
      encoding: 'utf8',
    });
    return { status: 0, output: stdout };
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string };
    return { status: err.status ?? -1, output: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

afterEach(() => {
  while (tempFiles.length > 0) {
    const file = tempFiles.pop();
    if (file) fs.rmSync(path.dirname(file), { recursive: true, force: true });
  }
});

describe('check-no-ref.mjs', () => {
  it('失效的 $ref（#/properties/…）被拦下，退出码 1 并指出位置', () => {
    const file = writeSample({
      openapi: '3.1.0',
      paths: {
        '/api/users': {
          get: {
            responses: {
              200: {
                content: {
                  'application/json': {
                    schema: { $ref: '#/properties/x' },
                  },
                },
              },
            },
          },
        },
      },
    });
    const result = run(file);
    expect(result.status).toBe(1);
    expect(result.output).toContain('失效引用');
    expect(result.output).toContain('#/properties/x');
  });

  it('数组里的失效 $ref 也能找到', () => {
    const file = writeSample({
      openapi: '3.1.0',
      components: { schemas: { User: { type: 'object' } } },
      paths: {
        '/api/users': {
          get: {
            responses: {
              200: {
                content: {
                  'application/json': {
                    schema: {
                      type: 'array',
                      items: [{ $ref: '#/components/schemas/User' }, { $ref: '#/definitions/User' }],
                    },
                  },
                },
              },
            },
          },
        },
      },
    });
    const result = run(file);
    expect(result.status).toBe(1);
    expect(result.output).toContain('#/definitions/User');
    expect(result.output).not.toContain('#/components/schemas/User');
  });

  it('只有 #/components/… 引用的合法文档通过，退出码 0', () => {
    const file = writeSample({
      openapi: '3.1.0',
      components: { schemas: { User: { type: 'object' } } },
      paths: {
        '/api/users': {
          get: {
            responses: {
              200: {
                content: {
                  'application/json': {
                    schema: { $ref: '#/components/schemas/User' },
                  },
                },
              },
            },
          },
        },
      },
    });
    const result = run(file);
    expect(result.status).toBe(0);
    expect(result.output).toContain('没有失效引用');
  });
});
