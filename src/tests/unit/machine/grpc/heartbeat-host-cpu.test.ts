/**
 * issue #119：机器端心跳带「宿主机全局 CPU」（host_cpu_usage，proto 字段 8）
 * 过载判定只看 cpu_usage（机器自己的 CPU），宿主机 CPU 单独上报、管理端只用来降权。
 * 以及 proto 改动的双向向后兼容（新机器端 → 旧管理端、旧机器端 → 新管理端）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as protoLoader from '@grpc/proto-loader';
import { readFileSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'url';
import type { Heartbeat } from '../../../../shared/types/grpc.js';
import { heartbeatMessageSchema } from '../../../../services/machine-grpc/schemas.js';

vi.mock('../../../../machine/grpc/system-info.js', () => ({
  getCpuUsage: vi.fn().mockReturnValue(12.5),
  getCpuUsages: vi.fn().mockReturnValue({ cpu: 12.5, hostCpu: 97 }),
  getMemoryUsage: vi.fn().mockReturnValue(62.3),
  getDiskUsage: vi.fn().mockResolvedValue(55.1),
}));

vi.mock('../../../../machine/health.service.js', () => ({ setGrpcConnected: vi.fn() }));

const mockBrowserService = vi.hoisted(() => ({
  getActiveSessions: vi.fn().mockReturnValue(3),
  sessionKeys: vi.fn().mockReturnValue(['s-a', 's-b']),
  sessionLastActivity: vi.fn().mockReturnValue([1000, 0]),
  closeBrowser: vi.fn().mockResolvedValue(true),
  closeAllBrowsers: vi.fn().mockResolvedValue(undefined),
  takeScreenshot: vi.fn().mockResolvedValue('/screenshots/a.jpeg'),
}));

vi.mock('../../../../machine/browser.service.js', () => ({ browserService: mockBrowserService }));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { ConnectionManager } from '@machine/grpc/connection-manager.js';

describe('machine/grpc ConnectionManager - 心跳携带 host_cpu_usage', () => {
  let cm: InstanceType<typeof ConnectionManager>;
  let mockCall: { write: ReturnType<typeof vi.fn>; on: ReturnType<typeof vi.fn> };

  beforeEach(() => {
    vi.clearAllMocks();
    cm = new ConnectionManager('machine-001', vi.fn(), vi.fn());
    cm.setConnected(true);
    mockCall = { write: vi.fn().mockReturnValue(true), on: vi.fn() };
    cm.setCall(mockCall as unknown as Parameters<ConnectionManager['setCall']>[0]);
  });

  function lastHeartbeat(): Record<string, unknown> {
    const messages = mockCall.write.mock.calls.map((c) => c[0] as { heartbeat?: Record<string, unknown> });
    const withHeartbeat = messages.filter((m) => m.heartbeat);
    return withHeartbeat[withHeartbeat.length - 1].heartbeat;
  }

  it('HC-01: 首次心跳：cpu_usage 是自身口径，host_cpu_usage 单独带宿主机全局值', async () => {
    await cm.sendInitialHeartbeat();

    expect(lastHeartbeat()).toMatchObject({ cpu_usage: 12.5, host_cpu_usage: 97 });
    // 两个口径必须出自同一次采样（宿主机差值只有一份状态，分开取第二次的差值是 0）
    const { getCpuUsages } = await import('../../../../machine/grpc/system-info.js');
    expect(vi.mocked(getCpuUsages)).toHaveBeenCalledTimes(1);
  });

  it('HC-02: 周期心跳同样带', async () => {
    await (cm as unknown as { sendHeartbeat(): Promise<void> }).sendHeartbeat();

    expect(lastHeartbeat()).toMatchObject({ cpu_usage: 12.5, host_cpu_usage: 97 });
  });

  it('HC-03: 响应管理端心跳请求的心跳同样带', async () => {
    await (cm as unknown as { handleManagerMessage(_m: unknown): Promise<void> }).handleManagerMessage({
      heartbeat_request: { timestamp: 1 },
    });

    expect(lastHeartbeat()).toMatchObject({ cpu_usage: 12.5, host_cpu_usage: 97 });
  });
});

describe('管理端 heartbeatSchema：host_cpu_usage', () => {
  const base: Heartbeat = { timestamp: 1, cpu_usage: 20, memory_usage: 40, active_sessions: 1 };

  it('HC-04: 可选的非负数；不传、0（旧机器端的 proto 默认值）都合法', () => {
    expect(heartbeatMessageSchema.safeParse({ machine_id: 'm-1', heartbeat: base }).success).toBe(true);
    expect(
      heartbeatMessageSchema.safeParse({ machine_id: 'm-1', heartbeat: { ...base, host_cpu_usage: 97 } }).success
    ).toBe(true);
    expect(
      heartbeatMessageSchema.safeParse({ machine_id: 'm-1', heartbeat: { ...base, host_cpu_usage: 0 } }).success
    ).toBe(true);
  });

  it('HC-05: 负数 / NaN / 超大值被拦下', () => {
    for (const bad of [-0.1, Number.NaN, 1e6 + 1]) {
      expect(
        heartbeatMessageSchema.safeParse({ machine_id: 'm-1', heartbeat: { ...base, host_cpu_usage: bad } }).success,
        String(bad)
      ).toBe(false);
    }
  });
});

describe('proto 兼容性（host_cpu_usage = 8）', () => {
  const protoPath = fileURLToPath(new URL('../../../../shared/protos/machine_service.proto', import.meta.url));
  const loaderOptions = { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true } as const;
  const fullProto = readFileSync(protoPath, 'utf8');
  // 「旧管理端 / 旧机器端」= 没有字段 8 的 proto，写进临时文件按同样方式加载
  const oldProto = fullProto.replace(/^.*host_cpu_usage.*\n/gm, '');
  const oldProtoDir = mkdtempSync(join(tmpdir(), 'pus-proto-119-'));
  const oldProtoPath = join(oldProtoDir, 'machine_service.proto');
  writeFileSync(oldProtoPath, oldProto);
  const fieldLine = fullProto.split('\n').find((line) => line.includes('host_cpu_usage')) ?? '';

  function load(path: string, messageName: string): protoLoader.MessageDefinition<Record<string, unknown>> {
    const definition = protoLoader.loadSync(path, loaderOptions);
    return definition[messageName] as protoLoader.MessageDefinition<Record<string, unknown>>;
  }

  it('HC-06: 字段编号固定为 8（7 是 #116 的会话活动时间，不复用），旧 proto 文本里确实没有它', () => {
    expect(fieldLine.trim()).toMatch(/^double host_cpu_usage = 8;/);
    const activityLine = fullProto.split('\n').find((line) => line.includes('session_last_activity_ms = 7'));
    expect(activityLine?.trim()).toMatch(/^repeated int64 session_last_activity_ms = 7;/);
    expect(oldProto).not.toContain('host_cpu_usage');
    expect(oldProto).toContain('session_last_activity_ms = 7');
  });

  it('HC-07: 新机器端 → 新管理端：数值原样往返', () => {
    const encode = load(protoPath, 'machine.MachineMessage');
    const heartbeat = {
      machine_id: 'machine-001',
      heartbeat: { timestamp: 1, cpu_usage: 12.5, memory_usage: 62.3, active_sessions: 2, host_cpu_usage: 97 },
    };

    const decoded = encode.deserialize(Buffer.from(encode.serialize(heartbeat))) as {
      heartbeat: { cpu_usage: number; host_cpu_usage: number };
    };

    expect(decoded.heartbeat.cpu_usage).toBe(12.5);
    expect(decoded.heartbeat.host_cpu_usage).toBe(97);
  });

  it('HC-08: 新机器端 → 旧管理端：旧 proto 解析新机器端的字节，不报错，其余字段完好', () => {
    const newMachine = load(protoPath, 'machine.MachineMessage');
    const oldManager = load(oldProtoPath, 'machine.MachineMessage');
    const bytes = Buffer.from(
      newMachine.serialize({
        machine_id: 'machine-001',
        heartbeat: {
          timestamp: 1,
          cpu_usage: 12.5,
          memory_usage: 40,
          disk_usage: 55.1,
          active_sessions: 2,
          active_session_ids: ['s-a', 's-b'],
          session_last_activity_ms: [1000, 0],
          host_cpu_usage: 97,
        },
      })
    );

    const decoded = oldManager.deserialize(bytes) as { machine_id: string; heartbeat: Record<string, unknown> };

    expect(decoded.machine_id).toBe('machine-001');
    expect(decoded.heartbeat.cpu_usage).toBe(12.5);
    expect(decoded.heartbeat.active_session_ids).toEqual(['s-a', 's-b']);
    expect(decoded.heartbeat).not.toHaveProperty('host_cpu_usage');
  });

  it('HC-09: 旧机器端 → 新管理端：新 proto 解析旧机器端的字节，host_cpu_usage 是默认值 0（管理端当未知），其余字段完好', () => {
    const oldMachine = load(oldProtoPath, 'machine.MachineMessage');
    const newManager = load(protoPath, 'machine.MachineMessage');
    const bytes = Buffer.from(
      oldMachine.serialize({
        machine_id: 'machine-001',
        heartbeat: {
          timestamp: 1,
          cpu_usage: 20,
          memory_usage: 40,
          active_sessions: 1,
          active_session_ids: ['s-a'],
        },
      })
    );

    const decoded = newManager.deserialize(bytes) as {
      machine_id: string;
      heartbeat: { cpu_usage: number; host_cpu_usage: number; active_session_ids: string[] };
    };

    expect(decoded.machine_id).toBe('machine-001');
    expect(decoded.heartbeat.cpu_usage).toBe(20);
    expect(decoded.heartbeat.active_session_ids).toEqual(['s-a']);
    expect(decoded.heartbeat.host_cpu_usage).toBe(0);
    // 默认值 0 能过管理端的入参校验，不会因为旧机器端没发这个字段把整条心跳拦掉
    expect(heartbeatMessageSchema.safeParse(decoded).success).toBe(true);
  });
});
