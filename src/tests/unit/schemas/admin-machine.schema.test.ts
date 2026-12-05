import { describe, it, expect } from 'vitest';
import { z } from 'zod';
import {
  MAX_MACHINE_INSTANCES,
  addMachineBodySchema,
  addMachineInputSchema,
  batchHealthCheckBodySchema,
  batchRestartBodySchema,
  updateMachineBodySchema,
} from '../../../schemas/admin-machine.schema.js';
import { MAX_BATCH_SIZE } from '../../../schemas/admin.schema.js';

function messages(error: z.ZodError): string[] {
  return error.issues.map((issue) => issue.message);
}

describe('addMachineBodySchema', () => {
  it('接受合法的机器配置，maxInstances 缺省 10', () => {
    expect(addMachineBodySchema.parse({ hostname: 'node-1', ip: '192.168.1.10' })).toEqual({
      hostname: 'node-1',
      ip: '192.168.1.10',
      maxInstances: 10,
    });
    expect(
      addMachineBodySchema.parse({
        hostname: 'node-1',
        ip: '10.0.0.255',
        grpcPort: 50051,
        proxyPort: 65535,
        maxInstances: MAX_MACHINE_INSTANCES,
      })
    ).toEqual({ hostname: 'node-1', ip: '10.0.0.255', grpcPort: 50051, proxyPort: 65535, maxInstances: 1000 });
  });

  it('缺主机名 / IP 时沿用原来的 400 文案', () => {
    for (const body of [{ ip: '192.168.1.1' }, { hostname: 'h', ip: '' }, { hostname: '', ip: '192.168.1.1' }]) {
      const result = addMachineBodySchema.safeParse(body);
      expect(result.success).toBe(false);
      if (!result.success) expect(messages(result.error)).toContain('主机名和IP地址不能为空');
    }
  });

  it.each(['invalid-ip', '256.1.1.1', '192.168.1', '1.2.3.4.5', '192.168.001.256', 'localhost; rm -rf /'])(
    '拒绝非法 IP %s',
    (ip) => {
      const result = addMachineBodySchema.safeParse({ hostname: 'h', ip });
      expect(result.success).toBe(false);
      if (!result.success) expect(messages(result.error)).toEqual(['无效的IP地址格式']);
    }
  );

  it.each([
    [{ grpcPort: 0 }, 'gRPC端口必须在1-65535之间'],
    [{ grpcPort: 65536 }, 'gRPC端口必须在1-65535之间'],
    [{ grpcPort: 50051.5 }, 'gRPC端口必须在1-65535之间'],
    [{ proxyPort: -1 }, '代理端口必须在1-65535之间'],
    [{ proxyPort: '8080' }, '代理端口必须在1-65535之间'],
  ])('端口越界 %j', (overrides, message) => {
    const result = addMachineBodySchema.safeParse({ hostname: 'h', ip: '192.168.1.1', ...overrides });
    expect(result.success).toBe(false);
    if (!result.success) expect(messages(result.error)).toEqual([message]);
  });

  it('maxInstances 必须是 1..1000 的整数', () => {
    for (const maxInstances of [0, -1, 1001, 2.5, '10', null]) {
      expect(addMachineBodySchema.safeParse({ hostname: 'h', ip: '192.168.1.1', maxInstances }).success).toBe(false);
    }
  });

  it('路由用的 InputSchema 只管类型和必填', () => {
    expect(addMachineInputSchema.safeParse({ hostname: 'h', ip: '192.168.1.1', grpcPort: 99999 }).success).toBe(true);
    expect(addMachineInputSchema.safeParse({ hostname: 'h' }).success).toBe(false);
    expect(addMachineInputSchema.safeParse({ hostname: 'h', ip: '1.1.1.1', grpcPort: 'x' }).success).toBe(false);
  });
});

describe('updateMachineBodySchema', () => {
  it('所有字段可选，文案沿用 admin-machine-api 路由原来的写法', () => {
    expect(updateMachineBodySchema.parse({})).toEqual({});
    expect(updateMachineBodySchema.parse({ hostname: 'node-2', ip: '10.1.1.1', proxyPort: 8080 })).toEqual({
      hostname: 'node-2',
      ip: '10.1.1.1',
      proxyPort: 8080,
    });
  });

  it.each([
    [{ ip: 'bad' }, '无效的 IP 地址格式'],
    [{ ip: '999.1.1.1' }, '无效的 IP 地址格式'],
    [{ grpcPort: 70000 }, 'gRPC 端口必须在 1-65535 之间'],
    [{ proxyPort: 0 }, '代理端口必须在 1-65535 之间'],
    [{ hostname: '' }, '主机名不能为空'],
    [{ maxInstances: 0 }, '最大实例数必须在 1-1000 之间'],
  ])('拒绝 %j', (overrides, message) => {
    const result = updateMachineBodySchema.safeParse(overrides);
    expect(result.success).toBe(false);
    if (!result.success) expect(messages(result.error)).toEqual([message]);
  });
});

describe('机器 ID 列表', () => {
  it('接受 uuid 和注册时自定义的 ID', () => {
    const ids = ['3f2b8c64-9d1e-4a7b-8c2d-0f1e2d3c4b5a', 'nas-01', 'xyz-mac'];
    expect(batchRestartBodySchema.parse({ machineIds: ids })).toEqual({ machineIds: ids });
    expect(batchHealthCheckBodySchema.parse({ machineIds: ids })).toEqual({ machineIds: ids });
  });

  it('空列表沿用原来的 400 文案', () => {
    const restart = batchRestartBodySchema.safeParse({ machineIds: [] });
    const health = batchHealthCheckBodySchema.safeParse({ machineIds: [] });
    expect(restart.success).toBe(false);
    expect(health.success).toBe(false);
    if (!restart.success) expect(messages(restart.error)).toContain('请提供要重启的机器 ID 列表');
    if (!health.success) expect(messages(health.error)).toContain('请提供要检查的机器 ID 列表');
  });

  it.each([[1], [null], [''], ['a b'], ['id;drop'], [{}]])('拒绝非法元素 %j', (ids) => {
    expect(batchRestartBodySchema.safeParse({ machineIds: ids }).success).toBe(false);
  });

  it('一次最多 100 台', () => {
    const ids = Array.from({ length: MAX_BATCH_SIZE }, (_, i) => `m${i}`);
    expect(batchRestartBodySchema.safeParse({ machineIds: ids }).success).toBe(true);
    expect(batchRestartBodySchema.safeParse({ machineIds: [...ids, 'more'] }).success).toBe(false);
  });
});
