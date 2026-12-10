import { describe, it, expect } from 'vitest';
import * as protoLoader from '@grpc/proto-loader';
import { fileURLToPath } from 'url';
import { SessionStatus } from '@shared/types/index.js';
import {
  registerRequestSchema,
  heartbeatMessageSchema,
  sessionStatusMessageSchema,
  sessionScreenshotMessageSchema,
  sessionScreenshotFailedMessageSchema,
  closeBrowserRequestSchema,
  machineStatusRequestSchema,
  machineIdSchema,
} from '../../../../services/machine-grpc/schemas.js';

/**
 * manager 侧 gRPC 入参 schema。输入尽量走一遍真实的 proto 序列化 / 反序列化，
 * 保证测到的字段类型和线上一致（int64 → 字符串、缺省字段带默认值）。
 */
const protoPath = fileURLToPath(new URL('../../../../shared/protos/machine_service.proto', import.meta.url));
const definition = protoLoader.loadSync(protoPath, {
  keepCase: true,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true,
});

function overTheWire(messageName: string, value: Record<string, unknown>): unknown {
  const MessageType = definition[messageName] as protoLoader.MessageDefinition<Record<string, unknown>>;
  return MessageType.deserialize(Buffer.from(MessageType.serialize(value)), MessageType);
}

describe('manager 侧 gRPC schema —— Register', () => {
  it('合法的注册请求通过', () => {
    const result = registerRequestSchema.safeParse(
      overTheWire('machine.RegisterRequest', {
        machine_id: 'machine-001',
        name: 'node-a',
        ip_address: '192.168.1.10',
        grpc_port: 50052,
        proxy_port: 8080,
        max_sessions: 10,
      })
    );
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({
        machine_id: 'machine-001',
        name: 'node-a',
        ip_address: '192.168.1.10',
        grpc_port: 50052,
        proxy_port: 8080,
        max_sessions: 10,
      });
    }
  });

  it.each([
    ['IPv6 地址', { ip_address: 'fe80::1' }],
    ['主机名', { ip_address: 'node-a.local' }],
    ['max_sessions 上限', { max_sessions: 1000 }],
  ])('接受%s', (_label, override) => {
    const result = registerRequestSchema.safeParse(
      overTheWire('machine.RegisterRequest', {
        machine_id: 'machine-001',
        name: 'node-a',
        ip_address: '192.168.1.10',
        grpc_port: 50052,
        proxy_port: 8080,
        max_sessions: 10,
        ...override,
      })
    );
    expect(result.success).toBe(true);
  });

  it('端口 / max_sessions 以字符串形态到达（不经 proto 的调用方）时也接受', () => {
    const result = registerRequestSchema.safeParse({
      machine_id: 'machine-001',
      name: 'node-a',
      ip_address: '192.168.1.10',
      grpc_port: '50052',
      proxy_port: '8080',
      max_sessions: '10',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({
        machine_id: 'machine-001',
        name: 'node-a',
        ip_address: '192.168.1.10',
        grpc_port: 50052,
        proxy_port: 8080,
        max_sessions: 10,
      });
    }
  });

  it('health_port：带了合法值（9102）就归一成数字', () => {
    const result = registerRequestSchema.safeParse(
      overTheWire('machine.RegisterRequest', {
        machine_id: 'machine-001',
        name: 'node-a',
        ip_address: '192.168.1.10',
        grpc_port: 50052,
        proxy_port: 8080,
        max_sessions: 10,
        health_port: 9102,
      })
    );
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.health_port).toBe(9102);
    }
  });

  it('health_port：字符串形态（不经 proto）也接受', () => {
    const result = registerRequestSchema.safeParse({
      machine_id: 'machine-001',
      name: 'node-a',
      ip_address: '192.168.1.10',
      grpc_port: 50052,
      proxy_port: 8080,
      max_sessions: 10,
      health_port: '9102',
    });
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.health_port).toBe(9102);
    }
  });

  it('health_port：旧机器端不带（proto 缺省在线上是 0）＝「没报」，归一成 undefined', () => {
    const result = registerRequestSchema.safeParse(
      overTheWire('machine.RegisterRequest', {
        machine_id: 'machine-001',
        name: 'node-a',
        ip_address: '192.168.1.10',
        grpc_port: 50052,
        proxy_port: 8080,
        max_sessions: 10,
      })
    );
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.health_port).toBeUndefined();
    }
  });

  it.each([
    ['health_port 负数', { health_port: -1 }],
    ['health_port 超过 65535', { health_port: 65536 }],
  ])('拒绝%s', (_label, override) => {
    const result = registerRequestSchema.safeParse(
      overTheWire('machine.RegisterRequest', {
        machine_id: 'machine-001',
        name: 'node-a',
        ip_address: '192.168.1.10',
        grpc_port: 50052,
        proxy_port: 8080,
        max_sessions: 10,
        ...override,
      })
    );
    expect(result.success).toBe(false);
  });

  it('拒绝非整数的 health_port（不经 proto 的形态）', () => {
    const result = registerRequestSchema.safeParse({
      machine_id: 'machine-001',
      name: 'node-a',
      ip_address: '192.168.1.10',
      grpc_port: 50052,
      proxy_port: 8080,
      max_sessions: 10,
      health_port: 1.5,
    });
    expect(result.success).toBe(false);
  });

  it.each([
    ['machine_id 带非法字符', { machine_id: 'machine/001' }],
    ['machine_id 超长', { machine_id: 'a'.repeat(65) }],
    ['machine_id 为空', { machine_id: '' }],
    ['name 超长', { name: 'n'.repeat(256) }],
    ['ip_address 是 URL', { ip_address: 'http://evil.example.com' }],
    ['ip_address 带端口', { ip_address: '192.168.1.10:80' }],
    ['ip_address 为空', { ip_address: '' }],
    ['grpc_port 为 0', { grpc_port: 0 }],
    ['grpc_port 超过 65535', { grpc_port: 65536 }],
    ['proxy_port 为负数', { proxy_port: -1 }],
    ['max_sessions 为 0', { max_sessions: 0 }],
    ['max_sessions 超过 1000', { max_sessions: 1001 }],
  ])('拒绝%s', (_label, override) => {
    const result = registerRequestSchema.safeParse(
      overTheWire('machine.RegisterRequest', {
        machine_id: 'machine-001',
        name: 'node-a',
        ip_address: '192.168.1.10',
        grpc_port: 50052,
        proxy_port: 8080,
        max_sessions: 10,
        ...override,
      })
    );
    expect(result.success).toBe(false);
  });

  // 已知坏样本：int64 / int32 字段不经 proto、直接以字符串形态到达时也要挡住非数字
  it.each([
    ['grpc_port', 'abc'],
    ['grpc_port', ''],
    ['grpc_port', '0x10'],
    ['max_sessions', 'NaN'],
    ['max_sessions', 1.5],
  ])('不经 proto 时非数字 / 非整数的 %s=%p 被拒', (field, value) => {
    const result = registerRequestSchema.safeParse({
      machine_id: 'machine-001',
      name: 'node-a',
      ip_address: '192.168.1.10',
      grpc_port: 50052,
      proxy_port: 8080,
      max_sessions: 10,
      [field]: value,
    });
    expect(result.success).toBe(false);
  });

  it('不是对象 / 缺字段时被拒', () => {
    expect(registerRequestSchema.safeParse(null).success).toBe(false);
    expect(registerRequestSchema.safeParse({}).success).toBe(false);
  });
});

describe('manager 侧 gRPC schema —— machine_id / session_id 格式', () => {
  it('machine_id 只允许字母数字 - _，1~64 位', () => {
    expect(machineIdSchema.safeParse('machine-001_X').success).toBe(true);
    expect(machineIdSchema.safeParse('a'.repeat(64)).success).toBe(true);
    for (const bad of ['', 'a'.repeat(65), 'machine 001', 'machine/001', '../etc', '机器', 12, null]) {
      expect(machineIdSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('CloseBrowser / GetMachineStatus 的 session_id / machine_id 格式不对时被拒', () => {
    expect(closeBrowserRequestSchema.safeParse({ session_id: '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6' }).success).toBe(
      true
    );
    expect(closeBrowserRequestSchema.safeParse({ session_id: '../../etc/passwd' }).success).toBe(false);
    expect(closeBrowserRequestSchema.safeParse({ session_id: '' }).success).toBe(false);
    expect(closeBrowserRequestSchema.safeParse({ session_id: 'x'.repeat(129) }).success).toBe(false);

    expect(machineStatusRequestSchema.safeParse({ machine_id: 'machine-001' }).success).toBe(true);
    expect(machineStatusRequestSchema.safeParse({ machine_id: 'machine 001' }).success).toBe(false);
    expect(machineStatusRequestSchema.safeParse({ machine_id: '' }).success).toBe(false);
  });
});

describe('manager 侧 gRPC schema —— heartbeat', () => {
  const valid = {
    machine_id: 'machine-001',
    heartbeat: {
      timestamp: '1700000000000',
      cpu_usage: 45.5,
      memory_usage: 62.3,
      disk_usage: 55.1,
      active_sessions: 3,
    },
  };

  it('合法心跳通过，timestamp（int64 字符串）归一成数字', () => {
    const result = heartbeatMessageSchema.safeParse(overTheWire('machine.MachineMessage', valid));
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.heartbeat).toEqual({
        timestamp: 1700000000000,
        cpu_usage: 45.5,
        memory_usage: 62.3,
        disk_usage: 55.1,
        active_sessions: 3,
        // 机器没上报会话列表时，proto 解出来是空数组
        active_session_ids: [],
        session_last_activity_ms: [],
        // 旧机器端不发 host_cpu_usage（#119）：proto 里是 double，解出来是默认值 0，管理端当未知
        host_cpu_usage: 0,
      });
    }
  });

  it('0 是合法值（刚启动的机器）', () => {
    const result = heartbeatMessageSchema.safeParse(
      overTheWire('machine.MachineMessage', {
        ...valid,
        heartbeat: { cpu_usage: 0, memory_usage: 0, active_sessions: 0 },
      })
    );
    expect(result.success).toBe(true);
  });

  // 已知坏样本：NaN / Infinity 经 JSON.stringify 会变成 null，直接在序列化前就被 proto 的 double 编码成非数字
  it.each([
    ['cpu_usage', -0.1],
    ['cpu_usage', 1e6 + 1],
    ['memory_usage', -1],
    ['disk_usage', -5],
    ['active_sessions', -1],
    ['active_sessions', 1.5],
    ['timestamp', 'abc'],
  ])('%s=%p 被拒', (field, value) => {
    const result = heartbeatMessageSchema.safeParse({ ...valid, heartbeat: { ...valid.heartbeat, [field]: value } });
    expect(result.success).toBe(false);
  });

  it('NaN / Infinity / 字符串指标被拒', () => {
    for (const bad of [NaN, Infinity, -Infinity, '45.5', null, undefined]) {
      const result = heartbeatMessageSchema.safeParse({ ...valid, heartbeat: { ...valid.heartbeat, cpu_usage: bad } });
      expect(result.success).toBe(false);
    }
  });
});

describe('manager 侧 gRPC schema —— session_status（直接进计费）', () => {
  const valid = {
    machine_id: 'machine-001',
    session_status: { session_id: 'sess-1', status: 'active', duration: 120 },
  };

  // 'active' / 'closed' 不在 SessionStatus 枚举里，但 handler 的 switch 会处理（活动上报计费 / 关闭扣费）
  it.each([...Object.values(SessionStatus), 'active', 'closed'])('合法状态 %s 通过', (status) => {
    const result = sessionStatusMessageSchema.safeParse(
      overTheWire('machine.MachineMessage', { ...valid, session_status: { ...valid.session_status, status } })
    );
    expect(result.success).toBe(true);
  });

  it.each(['', 'ACTIVE', 'running', 'activ', 'closed ', '<script>'])('非法状态 %p 被拒', (status) => {
    const result = sessionStatusMessageSchema.safeParse({
      ...valid,
      session_status: { ...valid.session_status, status },
    });
    expect(result.success).toBe(false);
  });

  it.each([
    ['负数', -1],
    ['NaN', NaN],
    ['Infinity', Infinity],
    ['小数', 1.5],
    ['字符串数字以外的内容', 'abc'],
    ['超出合理范围', 1e9 + 1],
    ['null', null],
  ])('非法 duration（%s）被拒', (_label, duration) => {
    const result = sessionStatusMessageSchema.safeParse({
      ...valid,
      session_status: { ...valid.session_status, duration },
    });
    expect(result.success).toBe(false);
  });

  it('duration 为 0 和字符串数字 "120" 都合法', () => {
    expect(
      sessionStatusMessageSchema.safeParse({ ...valid, session_status: { ...valid.session_status, duration: 0 } })
        .success
    ).toBe(true);
    const result = sessionStatusMessageSchema.safeParse({
      ...valid,
      session_status: { ...valid.session_status, duration: '120' },
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.session_status?.duration).toBe(120);
  });

  it('session_id 格式不对时被拒', () => {
    const result = sessionStatusMessageSchema.safeParse({
      ...valid,
      session_status: { ...valid.session_status, session_id: '../x' },
    });
    expect(result.success).toBe(false);
  });

  // reason：机器端关闭会话的原因（见 src/shared/types/grpc.ts 的 SessionCloseReason）
  it.each(['idle_timeout', 'resource_pressure'])('reason=%s 通过并保留', (reason) => {
    const result = sessionStatusMessageSchema.safeParse(
      overTheWire('machine.MachineMessage', {
        ...valid,
        session_status: { ...valid.session_status, status: 'closed', reason },
      })
    );
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.session_status?.reason).toBe(reason);
  });

  it('reason 是未知但格式合法的值时通过（老管理端最多按普通关闭结算，不能把整条消息丢掉）', () => {
    const result = sessionStatusMessageSchema.safeParse(
      overTheWire('machine.MachineMessage', {
        ...valid,
        session_status: { ...valid.session_status, status: 'closed', reason: 'some_future_reason' },
      })
    );
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.session_status?.reason).toBe('some_future_reason');
  });

  it.each([
    ['超过 64 个字符', 'a'.repeat(65)],
    ['带换行', 'idle_timeout\n'],
    ['带回车', 'idle_timeout\r'],
    ['带 NUL', 'idle_timeout\u0000'],
    ['数字', 42],
  ])('reason 不合法（%s）时整条消息判为不合法', (_label, reason) => {
    const result = sessionStatusMessageSchema.safeParse({
      ...valid,
      session_status: { ...valid.session_status, reason },
    });
    expect(result.success).toBe(false);
  });

  it('reason 正好 64 个字符、没带 reason 都合法', () => {
    expect(
      sessionStatusMessageSchema.safeParse({
        ...valid,
        session_status: { ...valid.session_status, reason: 'a'.repeat(64) },
      }).success
    ).toBe(true);
    expect(sessionStatusMessageSchema.safeParse(valid).success).toBe(true);
  });
});

describe('manager 侧 gRPC schema —— session_screenshot', () => {
  const valid = {
    machine_id: 'machine-001',
    session_screenshot: { session_id: 'sess-1', screenshot_url: '/screenshots/a.jpeg' },
  };

  it.each(['/screenshots/a.jpeg', 'http://example.com/a.jpeg', 'https://example.com/a.jpeg'])(
    '合法地址 %s 通过',
    (url) => {
      expect(
        sessionScreenshotMessageSchema.safeParse(
          overTheWire('machine.MachineMessage', {
            ...valid,
            session_screenshot: { ...valid.session_screenshot, screenshot_url: url },
          })
        ).success
      ).toBe(true);
    }
  );

  it.each([
    ['空串', ''],
    ['非 http 协议', 'javascript:alert(1)'],
    ['file 协议', 'file:///etc/passwd'],
    ['协议相对地址', '//evil.example.com/a.jpeg'],
    ['相对路径不带前导斜杠', 'screenshots/a.jpeg'],
    ['超长', `https://example.com/${'a'.repeat(1024)}`],
    ['带空白', 'http://exa mple.com/a.jpeg'],
    ['不是字符串', 123],
  ])('非法地址（%s）被拒', (_label, url) => {
    expect(
      sessionScreenshotMessageSchema.safeParse({
        ...valid,
        session_screenshot: { ...valid.session_screenshot, screenshot_url: url },
      }).success
    ).toBe(false);
  });

  it('1024 个字符恰好通过', () => {
    const url = `https://example.com/${'a'.repeat(1000)}`;
    expect(url.length).toBeLessThanOrEqual(1024);
    expect(
      sessionScreenshotMessageSchema.safeParse({
        ...valid,
        session_screenshot: { ...valid.session_screenshot, screenshot_url: url },
      }).success
    ).toBe(true);
  });

  it('session_id 格式不对时被拒', () => {
    const result = sessionScreenshotMessageSchema.safeParse({
      ...valid,
      session_screenshot: { ...valid.session_screenshot, session_id: 'a/b' },
    });
    expect(result.success).toBe(false);
  });
});

describe('manager 侧 gRPC schema —— session_screenshot_failed（截图失败回报）', () => {
  const valid = {
    machine_id: 'machine-001',
    session_screenshot_failed: { session_id: 'sess-1' },
  };

  it('线上往返后的合法消息通过', () => {
    const result = sessionScreenshotFailedMessageSchema.safeParse(overTheWire('machine.MachineMessage', valid));
    expect(result.success).toBe(true);
  });

  it.each([
    ['session_id 为空串（proto 默认值）', { session_id: '' }],
    ['session_id 含非法字符', { session_id: 'a/b' }],
    ['session_id 超长', { session_id: 'a'.repeat(129) }],
    ['session_id 不是字符串', { session_id: 123 }],
  ])('非法消息（%s）被拒', (_label, failed) => {
    const result = sessionScreenshotFailedMessageSchema.safeParse({
      ...valid,
      session_screenshot_failed: failed,
    });
    expect(result.success).toBe(false);
  });

  it('没带 session_screenshot_failed（其他消息）不受影响', () => {
    expect(
      sessionScreenshotFailedMessageSchema.safeParse({
        machine_id: 'machine-001',
        session_screenshot_failed: null,
      }).success
    ).toBe(true);
  });
});
