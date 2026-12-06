/**
 * issue #107：机器端心跳带「会话最后活动时间」（session_last_activity_ms），与 active_session_ids 同序同长
 * 以及 proto 改动的双向向后兼容（新机器端 → 旧管理端、旧机器端 → 新管理端）
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as protoLoader from '@grpc/proto-loader';
import { readFileSync, mkdtempSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { fileURLToPath } from 'url';

vi.mock('../../../../machine/grpc/system-info.js', () => ({
  getCpuUsage: vi.fn().mockReturnValue(45.5),
  getCpuUsages: vi.fn().mockReturnValue({ cpu: 45.5, hostCpu: 45.5 }),
  getMemoryUsage: vi.fn().mockReturnValue(62.3),
  getDiskUsage: vi.fn().mockResolvedValue(55.1),
}));

vi.mock('../../../../machine/health.service.js', () => ({ setGrpcConnected: vi.fn() }));

const mockBrowserService = vi.hoisted(() => ({
  // 固定的「现在」，断言里直接拿它算
  now: 1_764_984_000_000,
  getActiveSessions: vi.fn().mockReturnValue(3),
  sessionKeys: vi.fn().mockReturnValue(['s-connected-a', 's-fresh', 's-never-connected']),
  sessionLastActivity: vi.fn().mockReturnValue([1_764_984_000_000 - 812_000, 1_764_984_000_000 - 1_000, 0]),
  closeBrowser: vi.fn().mockResolvedValue(true),
  closeAllBrowsers: vi.fn().mockResolvedValue(undefined),
  takeScreenshot: vi.fn().mockResolvedValue('/screenshots/a.jpeg'),
}));

vi.mock('../../../../machine/browser.service.js', () => ({ browserService: mockBrowserService }));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const NOW = mockBrowserService.now;

import { ConnectionManager } from '@machine/grpc/connection-manager.js';
import { listSessionLastActivity } from '@machine/browser-connection.js';
import type { ConnectionState } from '@machine/browser-connection.js';

describe('listSessionLastActivity', () => {
  it('HA-01: 与 sessions 的键顺序一一对应；已连接的取 connection.lastActivity，没接入过的为 0', () => {
    const state = {
      sessions: new Map([
        ['a', {}],
        ['b', {}],
        ['c', {}],
      ]),
      connections: new Map([
        // 故意打乱插入顺序，确认取的是 sessions 的顺序
        ['c', { connectedAt: 5, lastActivity: 500, totalConnectedTime: 0 }],
        ['a', { connectedAt: 1, lastActivity: 100, totalConnectedTime: 0 }],
      ]),
      disconnectionTimers: new Map(),
      connectTimers: new Map(),
      emit: vi.fn(),
    } as unknown as ConnectionState;

    expect([...state.sessions.keys()]).toEqual(['a', 'b', 'c']);
    expect(listSessionLastActivity(state)).toEqual([100, 0, 500]);
  });

  it('HA-02: 没有会话时是空数组', () => {
    const state = { sessions: new Map(), connections: new Map() } as unknown as ConnectionState;
    expect(listSessionLastActivity(state)).toEqual([]);
  });
});

describe('machine/grpc ConnectionManager - 心跳携带 session_last_activity_ms', () => {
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

  it('HA-03: 首次心跳带的 session_last_activity_ms 与 active_session_ids 同序、长度一致', async () => {
    await cm.sendInitialHeartbeat();

    const heartbeat = lastHeartbeat();
    expect(heartbeat.active_session_ids).toEqual(['s-connected-a', 's-fresh', 's-never-connected']);
    expect(heartbeat.session_last_activity_ms).toEqual([NOW - 812_000, NOW - 1_000, 0]);
    expect((heartbeat.session_last_activity_ms as number[]).length).toBe(
      (heartbeat.active_session_ids as string[]).length
    );
  });

  it('HA-04: 周期心跳同样带', async () => {
    await (cm as unknown as { sendHeartbeat(): Promise<void> }).sendHeartbeat();

    expect(lastHeartbeat().session_last_activity_ms).toEqual([NOW - 812_000, NOW - 1_000, 0]);
  });

  it('HA-05: 响应管理端心跳请求的心跳同样带', async () => {
    await (cm as unknown as { handleManagerMessage(_m: unknown): Promise<void> }).handleManagerMessage({
      heartbeat_request: { timestamp: 1 },
    });

    const heartbeat = lastHeartbeat();
    expect(heartbeat.session_last_activity_ms).toEqual([NOW - 812_000, NOW - 1_000, 0]);
    expect(heartbeat.active_session_ids).toEqual(['s-connected-a', 's-fresh', 's-never-connected']);
  });

  it('HA-06: 机器上没有会话时是空数组', async () => {
    mockBrowserService.sessionKeys.mockReturnValue([]);
    mockBrowserService.sessionLastActivity.mockReturnValue([]);
    mockBrowserService.getActiveSessions.mockReturnValue(0);

    await cm.sendInitialHeartbeat();

    expect(lastHeartbeat()).toMatchObject({ active_sessions: 0, active_session_ids: [], session_last_activity_ms: [] });
  });
});

describe('proto 兼容性', () => {
  const protoPath = fileURLToPath(new URL('../../../../shared/protos/machine_service.proto', import.meta.url));
  const loaderOptions = { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true } as const;
  const fullProto = readFileSync(protoPath, 'utf8');
  // 「旧管理端 / 旧机器端」= 没有字段 7 的 proto，写进临时文件按同样方式加载
  const oldProto = fullProto.replace(/^.*session_last_activity_ms.*\n/gm, '');
  const oldProtoDir = mkdtempSync(join(tmpdir(), 'pus-proto-107-'));
  const oldProtoPath = join(oldProtoDir, 'machine_service.proto');
  writeFileSync(oldProtoPath, oldProto);
  const fieldLine = fullProto.split('\n').find((line) => line.includes('session_last_activity_ms')) ?? '';

  function load(path: string, messageName: string): protoLoader.MessageDefinition<Record<string, unknown>> {
    const definition = protoLoader.loadSync(path, loaderOptions);
    return definition[messageName] as protoLoader.MessageDefinition<Record<string, unknown>>;
  }

  it('HA-07: 字段编号固定为 7，旧 proto 文本里确实没有它（否则下面的兼容用例是空测）', () => {
    expect(fieldLine.trim()).toMatch(/^repeated int64 session_last_activity_ms = 7;/);
    expect(oldProto).not.toContain('session_last_activity_ms');
  });

  it('HA-08: 新机器端 → 新管理端：int64 以字符串到达，数值和顺序不变，没发时是空数组', () => {
    const encode = load(protoPath, 'machine.MachineMessage');
    const heartbeat = {
      machine_id: 'machine-001',
      heartbeat: {
        timestamp: NOW,
        cpu_usage: 45.5,
        memory_usage: 62.3,
        disk_usage: 55.1,
        active_sessions: 3,
        active_session_ids: ['s-a', 's-b', 's-c'],
        session_last_activity_ms: [NOW - 812_000, NOW - 1_000, 0],
      },
    };

    const decoded = encode.deserialize(Buffer.from(encode.serialize(heartbeat))) as {
      heartbeat: { active_session_ids: string[]; session_last_activity_ms: string[] };
    };

    expect(decoded.heartbeat.session_last_activity_ms.map(Number)).toEqual([NOW - 812_000, NOW - 1_000, 0]);
    expect(decoded.heartbeat.active_session_ids).toEqual(['s-a', 's-b', 's-c']);

    const withoutField = encode.deserialize(
      Buffer.from(
        encode.serialize({ ...heartbeat, heartbeat: { ...heartbeat.heartbeat, session_last_activity_ms: [] } })
      )
    ) as { heartbeat: { session_last_activity_ms: string[] } };
    expect(withoutField.heartbeat.session_last_activity_ms).toEqual([]);
  });

  it('HA-09: 新机器端 → 旧管理端：旧 proto 解析新机器端的字节，不报错，其余字段完好', () => {
    const newMachine = load(protoPath, 'machine.MachineMessage');
    const oldManager = load(oldProtoPath, 'machine.MachineMessage');
    const bytes = Buffer.from(
      newMachine.serialize({
        machine_id: 'machine-001',
        heartbeat: {
          timestamp: NOW,
          cpu_usage: 96,
          memory_usage: 40,
          disk_usage: 55.1,
          active_sessions: 2,
          active_session_ids: ['s-a', 's-b'],
          session_last_activity_ms: [NOW - 812_000, NOW - 1_000],
        },
      })
    );

    const decoded = oldManager.deserialize(bytes) as { machine_id: string; heartbeat: Record<string, unknown> };

    expect(decoded.machine_id).toBe('machine-001');
    expect(decoded.heartbeat.cpu_usage).toBe(96);
    expect(decoded.heartbeat.active_session_ids).toEqual(['s-a', 's-b']);
    expect(decoded.heartbeat).not.toHaveProperty('session_last_activity_ms');
  });

  it('HA-10: 旧机器端 → 新管理端：新 proto 解析旧机器端的字节，字段 7 是空数组，其余字段完好', () => {
    const oldMachine = load(oldProtoPath, 'machine.MachineMessage');
    const newManager = load(protoPath, 'machine.MachineMessage');
    const bytes = Buffer.from(
      oldMachine.serialize({
        machine_id: 'machine-001',
        heartbeat: {
          timestamp: NOW,
          cpu_usage: 20,
          memory_usage: 40,
          disk_usage: 55.1,
          active_sessions: 1,
          active_session_ids: ['s-a'],
        },
      })
    );

    const decoded = newManager.deserialize(bytes) as {
      heartbeat: { cpu_usage: number; active_session_ids: string[]; session_last_activity_ms: string[] };
    };

    expect(decoded.heartbeat.cpu_usage).toBe(20);
    expect(decoded.heartbeat.active_session_ids).toEqual(['s-a']);
    expect(decoded.heartbeat.session_last_activity_ms).toEqual([]);
  });
});
