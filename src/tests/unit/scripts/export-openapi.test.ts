import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';

// 这个插件全局只能注册一次（装的是 process 信号处理器），同一个进程里第二次起应用会直接抛错；
// 它管的是进程退出流程，和这里测的导出无关
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

import { buildManager } from '../../../manager/app.js';
import { removeTestEndpoints } from '../../../../scripts/export-openapi.js';

type PathMap = Record<string, unknown>;
type Spec = { paths?: PathMap; tags?: unknown };

/** 递归收集所有 $ref 的值（与 admin-ui/scripts/check-no-ref.mjs 同一判定：不以 #/components/ 开头都算失效） */
function collectRefValues(value: unknown): string[] {
  const refs: string[] = [];
  const walk = (node: unknown): void => {
    if (Array.isArray(node)) {
      node.forEach(walk);
      return;
    }
    if (node !== null && typeof node === 'object') {
      for (const [key, child] of Object.entries(node)) {
        if (key === '$ref' && typeof child === 'string') refs.push(child);
        else walk(child);
      }
    }
  };
  walk(value);
  return refs;
}

describe('removeTestEndpoints（导出脚本的路径剔除）', () => {
  it('剔除 /api/admin/test/* 前缀的造数接口，其余路径、字段与顺序原样保留', () => {
    const spec = {
      openapi: '3.0.0',
      info: { title: 'x', version: '1.0.0' },
      paths: {
        '/health': { get: {} },
        '/api/admin/test/sessions': { post: {} },
        '/api/admin/test/machines': { post: {} },
        '/api/admin/users': { get: {} },
      },
    };

    const exported = removeTestEndpoints(spec);

    expect(Object.keys(exported.paths ?? {})).toEqual(['/health', '/api/admin/users']);
    expect(exported.openapi).toBe('3.0.0');
    expect(exported.info).toEqual({ title: 'x', version: '1.0.0' });
  });
});

/**
 * 用 buildManager() 起真实应用取 swagger 文档：证明 NODE_ENV=test 下造数接口确实被注册
 * （导出脚本剔除的前提），剔除后的文档满足 check-no-ref 的判定。
 */
describe('真实应用的 OpenAPI 导出', () => {
  let app: FastifyInstance;
  let spec: Spec;

  beforeAll(async () => {
    app = await buildManager();
    await app.ready();
    spec = app.swagger() as Spec;
  });

  afterAll(async () => {
    await app.close();
  });

  it('test 环境确实注册了 /api/admin/test/* 造数接口（否则剔除是空操作）', () => {
    const paths = Object.keys(spec.paths ?? {});

    expect(paths.filter((p) => p.startsWith('/api/admin/test/')).length).toBeGreaterThan(0);
  });

  it('剔除后不含任何 /api/admin/test/* 路径，常规接口保留', () => {
    const exported = removeTestEndpoints(spec);
    const paths = Object.keys(exported.paths ?? {});

    expect(paths.some((p) => p.startsWith('/api/admin/test/'))).toBe(false);
    expect(paths).toContain('/api/admin/users');
    expect(paths).toContain('/api/admin/sessions');
  });

  it('swagger 标签与路由实际使用的 tags 对齐（07 第 3 节）', () => {
    expect(spec.tags).toEqual([
      { name: 'auth', description: '认证与登录态' },
      { name: 'console', description: '管理后台专用接口' },
      { name: 'admin', description: '管理员接口' },
      { name: 'users', description: '用户接口（SDK / API Key）' },
      { name: 'sessions', description: '会话接口（SDK / API Key）' },
      { name: 'machines', description: '机器接口' },
      { name: 'storage', description: '存储管理接口' },
      { name: 'files', description: '文件接口' },
    ]);
  });

  it('GET /api/admin/users 的 items 收紧为具名字段（05 第 3.3 节 + B-02 has_api_key + allow_cloud）', () => {
    const exported = removeTestEndpoints(spec);
    const usersGet = ((exported.paths ?? {})['/api/admin/users'] as { get?: { responses?: Record<string, unknown> } })
      .get;
    const responseSchema = (
      usersGet?.responses?.['200'] as {
        content?: { 'application/json'?: { schema?: unknown } };
      }
    )?.content?.['application/json']?.schema as {
      properties?: { data?: { properties?: { items?: { items?: { properties?: Record<string, unknown> } } } } };
    };

    const itemProperties = responseSchema.properties?.data?.properties?.items?.items?.properties ?? {};
    expect(Object.keys(itemProperties).sort()).toEqual([
      'allow_cloud',
      'created_at',
      'credits',
      'email',
      'has_api_key',
      'id',
      'role',
      'status',
      'username',
    ]);
  });

  it('剔除后的文档没有任何失效 $ref（check-no-ref 的判定）', () => {
    const exported = removeTestEndpoints(spec);
    const invalid = collectRefValues(exported).filter((ref) => !ref.startsWith('#/components/'));

    expect(invalid).toEqual([]);
  });
});
