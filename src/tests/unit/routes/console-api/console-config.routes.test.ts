import { describe, it, expect, beforeAll, afterAll, afterEach, vi } from 'vitest';
import type { FastifyInstance } from 'fastify';
import { buildManager } from '../../../../manager/app.js';
import { env, isDemoEnabled } from '../../../../config/env.js';
import { MAX_FILE_SIZE } from '../../../../schemas/file.schema.js';
import { MAX_RECHARGE_AMOUNT } from '../../../../schemas/common.schema.js';
import { MAX_BATCH_SIZE } from '../../../../schemas/admin.schema.js';
import { MAX_SESSION_BATCH_SIZE } from '../../../../schemas/admin-api.schema.js';

// graceful-shutdown 全局只能装一次进程信号处理器，它和这里要测的配置接口无关
vi.mock('fastify-graceful-shutdown', () => ({ default: async () => {} }));

describe('console-api GET /api/config（运行时配置）', () => {
  let app: FastifyInstance;
  // 模块加载时（还没被任何用例改过）的原始值，用例之间改完要还原
  const ORIGINAL_MANAGER_URL = env.PUBLIC_MANAGER_URL;

  beforeAll(async () => {
    app = await buildManager();
    await app.ready();
  });

  afterAll(async () => {
    await app.close();
  });

  afterEach(() => {
    env.PUBLIC_MANAGER_URL = ORIGINAL_MANAGER_URL;
  });

  it('未登录（不带 Cookie）可访问：200 且 success=true', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/config' });
    expect(res.statusCode).toBe(200);
    expect(res.json().success).toBe(true);
  });

  it('响应头带 Cache-Control: public, max-age=60', async () => {
    const res = await app.inject({ method: 'GET', url: '/api/config' });
    expect(res.statusCode).toBe(200);
    expect(res.headers['cache-control']).toBe('public, max-age=60');
  });

  describe('managerUrl 的三种取值', () => {
    it('PUBLIC_MANAGER_URL 未设置 → null', async () => {
      env.PUBLIC_MANAGER_URL = undefined;

      const res = await app.inject({ method: 'GET', url: '/api/config' });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.managerUrl).toBeNull();
    });

    it.each([
      ['http://0.0.0.0:3000', '带协议'],
      ['0.0.0.0:3000', '不带协议'],
    ])('包含 0.0.0.0（%s，%s）→ null', async (raw) => {
      env.PUBLIC_MANAGER_URL = raw;

      const res = await app.inject({ method: 'GET', url: '/api/config' });
      expect(res.json().data.managerUrl).toBeNull();
    });

    it.each([
      ['https://manager.example.com', 'manager.example.com'],
      ['http://manager.example.com:3000', 'manager.example.com:3000'],
      ['manager.example.com:3000', 'manager.example.com:3000'],
    ])('配置值去掉 http(s) 前缀：%s → %s', async (raw, expected) => {
      env.PUBLIC_MANAGER_URL = raw;

      const res = await app.inject({ method: 'GET', url: '/api/config' });
      expect(res.json().data.managerUrl).toBe(expected);
    });
  });

  it('响应 JSON 里不出现任何环境变量原文里像密钥的东西', async () => {
    // 前置条件：单测环境里这两个变量有值（unit.setup.ts 注入），否则断言没有意义
    const jwtSecret = process.env.JWT_SECRET ?? '';
    const adminPassword = process.env.ADMIN_PASSWORD ?? '';
    expect(jwtSecret).toBeTruthy();
    expect(adminPassword).toBeTruthy();
    // 配一个正常值，让 managerUrl 也真正出现在响应里
    env.PUBLIC_MANAGER_URL = 'manager.example.com:3000';

    const res = await app.inject({ method: 'GET', url: '/api/config' });
    expect(res.statusCode).toBe(200);
    const text = JSON.stringify(res.json());
    expect(text).not.toContain(jwtSecret);
    expect(text).not.toContain(adminPassword);
  });

  it('字段与 05 第 4.4 节的表逐项一致（键名、取值来源）', async () => {
    env.PUBLIC_MANAGER_URL = 'manager.example.com:3000';

    const res = await app.inject({ method: 'GET', url: '/api/config' });
    expect(res.statusCode).toBe(200);
    const data = res.json().data;

    // 顶层恰好这五个字段；demo 与 limits 的子字段也恰好这两个 / 四个
    expect(Object.keys(data).sort()).toEqual(['demo', 'grpcPort', 'limits', 'managerUrl', 'proxyPort']);
    expect(Object.keys(data.demo).sort()).toEqual(['enabled', 'idleTimeoutSeconds']);
    expect(Object.keys(data.limits).sort()).toEqual([
      'maxBatchUsers',
      'maxRechargeAmount',
      'maxSessionBatch',
      'maxUploadBytes',
    ]);

    // 取值与 05 第 4.4 节「来源」列逐项对上
    expect(data.managerUrl).toBe('manager.example.com:3000');
    expect(data.grpcPort).toBe(env.GRPC_PORT);
    expect(data.proxyPort).toBe(env.PROXY_PORT);
    expect(data.demo.enabled).toBe(isDemoEnabled());
    expect(data.demo.idleTimeoutSeconds).toBe(env.DEMO_IDLE_TIMEOUT);
    expect(data.limits.maxUploadBytes).toBe(MAX_FILE_SIZE);
    expect(data.limits.maxRechargeAmount).toBe(MAX_RECHARGE_AMOUNT);
    expect(data.limits.maxBatchUsers).toBe(MAX_BATCH_SIZE);
    expect(data.limits.maxSessionBatch).toBe(MAX_SESSION_BATCH_SIZE);

    // 05 第 4.4 节定义的响应 zod schema 要能原样解析这段 data。
    // 动态 import：先红后绿阶段 console.schema.js 还没有这个导出，静态 import 会让
    // 整个测试文件在收集阶段就挂掉，其余用例就看不到各自的 404 了
    const { consoleConfigSchema } = await import('../../../../schemas/console.schema.js');
    consoleConfigSchema.parse(data);
  });
});
