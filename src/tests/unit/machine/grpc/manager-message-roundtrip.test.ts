import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as protoLoader from '@grpc/proto-loader';
import { fileURLToPath } from 'url';
import { readFileSync } from 'fs';
import type { ManagerMessage, MachineMessage } from '@shared/types/grpc.js';

vi.mock('../../../../machine/grpc/system-info.js', () => ({
  getCpuUsage: vi.fn().mockReturnValue(45.5),
  getCpuUsages: vi.fn().mockReturnValue({ cpu: 45.5, hostCpu: 45.5 }),
  getMemoryUsage: vi.fn().mockReturnValue(62.3),
  getDiskUsage: vi.fn().mockResolvedValue(55.1),
}));

vi.mock('../../../../machine/health.service.js', () => ({ setGrpcConnected: vi.fn() }));

const mockBrowserService = vi.hoisted(() => ({
  takeScreenshot: vi.fn().mockResolvedValue('/screenshots/a.jpeg'),
  closeAllBrowsers: vi.fn().mockResolvedValue(undefined),
}));

vi.mock('../../../../machine/browser.service.js', () => ({ browserService: mockBrowserService }));

const { ConnectionManager } = await import('@machine/grpc/connection-manager.js');

/**
 * TS 类型是手写的，不从 proto 生成，两边可能对不上。
 * 这里用 proto-loader 真实序列化 + 反序列化走一遍，看 ManagerMessage 的每个分支经过线上之后还剩什么：
 * 不在 oneof 里的分支序列化出来是 0 字节，machine 只会收到一个空对象。
 */
const protoPath = fileURLToPath(new URL('../../../../shared/protos/machine_service.proto', import.meta.url));
// 与 src/machine/grpc/index.ts 的加载参数保持一致
const definition = protoLoader.loadSync(protoPath, {
  keepCase: true,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true,
});
const ManagerMessageType = definition['machine.ManagerMessage'] as protoLoader.MessageDefinition<
  Record<string, unknown>
>;

function overTheWire(message: ManagerMessage): Record<string, unknown> {
  const buffer = Buffer.from(ManagerMessageType.serialize(message as Record<string, unknown>));
  return ManagerMessageType.deserialize(buffer, ManagerMessageType);
}

/** 去掉值为 null / undefined 的 key，只看线上真正"还剩什么" */
function remaining(message: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(message).filter(([, value]) => value !== null && value !== undefined));
}

describe('ManagerMessage 线上往返', () => {
  it('proto 源文件里 ManagerMessage 的 oneof 有哪四个分支（shutdown / error 有意不放进来）', () => {
    const protoSource = readFileSync(protoPath, 'utf-8');
    const block = protoSource.match(/message ManagerMessage \{[\s\S]*?oneof message \{([\s\S]*?)\}/);
    expect(block).not.toBeNull();
    const names = (block?.[1] ?? '')
      .split('\n')
      .map((line) => line.trim().split(/\s+/)[1])
      .filter(Boolean)
      .sort();
    expect(names).toEqual(['close_browser', 'heartbeat_request', 'request_screenshot', 'restart']);
    // 这两个是 TS 类型里留着但不在线上传输的分支；要补进 oneof 属于行为变更，得单独决定
    expect(names).not.toContain('shutdown');
    expect(names).not.toContain('error');
  });

  it.each([
    ['heartbeat_request', { heartbeat_request: { timestamp: 1700000000000 } }],
    ['close_browser', { close_browser: { session_id: 'sess-1' } }],
    ['restart', { restart: { timestamp: 1700000000000 } }],
    ['request_screenshot', { request_screenshot: { session_id: 'sess-1' } }],
  ] as const)('proto 里有的分支 %s 线上往返后保留', (_label, message) => {
    const received = remaining(overTheWire(message as ManagerMessage));
    expect(received[Object.keys(message)[0]]).toBeDefined();
    // 线上不是 0 字节：真的带上了内容
    expect(ManagerMessageType.serialize(message as never).length).toBeGreaterThan(0);
  });

  it.each([
    // 已知坏样本：这两个分支只在 TS 类型里存在
    ['shutdown', { shutdown: { timestamp: 1700000000000, permanent: true } }],
    ['error', { error: { message: '缺少机器 ID' } }],
  ] as const)('proto 里没有的分支 %s 线上往返后丢失', (field, message) => {
    const received = remaining(overTheWire(message as ManagerMessage));
    expect(received).not.toHaveProperty(field);
    // 序列化出来就是 0 字节：等价于一条空消息，machine 那边只会收到一个空对象
    expect(Buffer.from(ManagerMessageType.serialize(message as never)).length).toBe(0);
    expect(received).toEqual(remaining(overTheWire({} as ManagerMessage)));
  });

  it('request_screenshot 往返后 session_id 不丢', () => {
    const received = remaining(overTheWire({ request_screenshot: { session_id: 'sess-1' } }));
    // proto-loader 开了 oneofs: true：反序列化的结果里多一个 oneof 的判别字段 message，值是被选中的分支名
    expect(received).toEqual({ request_screenshot: { session_id: 'sess-1' }, message: 'request_screenshot' });
  });

  it('空消息往返后是一个没有任何分支的空对象', () => {
    // 没被选中的子消息字段在 deserialize 的结果里是 undefined（不是 null）
    expect(overTheWire({} as ManagerMessage)).toEqual({});
  });

  it('shutdown 和 restart 同时设置时只有 restart 能过线（shutdown 被丢弃）', () => {
    const received = remaining(
      overTheWire({ restart: { timestamp: 1 }, shutdown: { permanent: true } } as ManagerMessage)
    );
    expect(received).toHaveProperty('restart');
    expect(received).not.toHaveProperty('shutdown');
  });
});

// ---------------------------------------------------------------------------
// MachineMessage 方向（machine → manager）：截图失败回报 session_screenshot_failed
// ---------------------------------------------------------------------------

const MachineMessageType = definition['machine.MachineMessage'] as protoLoader.MessageDefinition<
  Record<string, unknown>
>;

/** MachineMessage 的线上往返：serialize + deserialize，看还剩什么 */
function machineMessageOverTheWire(message: MachineMessage): Record<string, unknown> {
  const buffer = Buffer.from(MachineMessageType.serialize(message as Record<string, unknown>));
  return MachineMessageType.deserialize(buffer, MachineMessageType);
}

describe('MachineMessage 线上往返（截图失败回报）', () => {
  it('session_screenshot_failed 带着会话 id 往返后保留，且不是 0 字节', () => {
    const message: MachineMessage = {
      machine_id: 'machine-001',
      session_screenshot_failed: { session_id: 'sess-1' },
    };
    const buffer = Buffer.from(MachineMessageType.serialize(message as Record<string, unknown>));
    expect(buffer.length).toBeGreaterThan(0);

    const received = machineMessageOverTheWire(message);
    expect(received.session_screenshot_failed).toMatchObject({ session_id: 'sess-1' });
  });
});

describe('真实 proto 往返之后交给 machine 的 handleManagerMessage', () => {
  let dataHandler: (_message: unknown) => void;

  beforeEach(() => {
    vi.clearAllMocks();
    const handlers: Record<string, (_message: unknown) => void> = {};
    const mockCall = {
      on: vi.fn((event: string, handler: (_message: unknown) => void) => {
        handlers[event] = handler;
      }),
      write: vi.fn().mockReturnValue(true),
      end: vi.fn(),
    };
    const cm = new ConnectionManager('machine-001', vi.fn(), vi.fn());
    cm.setConnected(true);
    cm.setupStreamHandlers(mockCall as unknown as Record<string, unknown>);
    dataHandler = handlers['data'];
  });

  /** handleManagerMessage 是异步的，等微任务 + 定时器跑完再看结果 */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  it('manager 发的 request_screenshot 过线后 machine 会按同一个 session id 截图', async () => {
    const sessionId = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';
    const received = overTheWire({ request_screenshot: { session_id: sessionId } });

    dataHandler(received);
    await settle();

    expect(mockBrowserService.takeScreenshot).toHaveBeenCalledTimes(1);
    expect(mockBrowserService.takeScreenshot).toHaveBeenCalledWith(sessionId);
  });

  it('manager 发的 shutdown 过线后 machine 什么也不做（命令到不了）', async () => {
    const received = overTheWire({ shutdown: { timestamp: 1, permanent: true } });
    // 过线之后 machine 收到的是空对象：它会打一条"未知类型的消息"的 warn，然后什么都不做
    expect(received).toEqual({});

    dataHandler(received);
    await settle();

    expect(mockBrowserService.closeAllBrowsers).not.toHaveBeenCalled();
    expect(mockBrowserService.takeScreenshot).not.toHaveBeenCalled();
  });
});

describe('机器端截图失败回报（request_screenshot → session_screenshot_failed）', () => {
  const sessionId = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';
  let dataHandler: (_message: unknown) => void;
  let mockWrite: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    const handlers: Record<string, (_message: unknown) => void> = {};
    mockWrite = vi.fn().mockReturnValue(true);
    const mockCall = {
      on: vi.fn((event: string, handler: (_message: unknown) => void) => {
        handlers[event] = handler;
      }),
      write: mockWrite,
      end: vi.fn(),
    };
    const cm = new ConnectionManager('machine-001', vi.fn(), vi.fn());
    cm.setConnected(true);
    cm.setupStreamHandlers(mockCall as unknown as Record<string, unknown>);
    dataHandler = handlers['data'];
  });

  /** handleManagerMessage 是异步的，等微任务 + 定时器跑完再看结果 */
  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  function sendScreenshotRequest() {
    dataHandler(overTheWire({ request_screenshot: { session_id: sessionId } } as ManagerMessage));
  }

  it('takeScreenshot 返回 undefined（截图失败）时往流里写 session_screenshot_failed（带会话 id）', async () => {
    mockBrowserService.takeScreenshot.mockResolvedValue(undefined);

    sendScreenshotRequest();
    await settle();

    expect(mockWrite).toHaveBeenCalledTimes(1);
    const written = mockWrite.mock.calls[0][0] as MachineMessage;
    expect(written.machine_id).toBe('machine-001');
    expect(written.session_screenshot_failed).toEqual({ session_id: sessionId });
  });

  it('takeScreenshot 抛错时也写 session_screenshot_failed', async () => {
    mockBrowserService.takeScreenshot.mockRejectedValue(new Error('Target closed'));

    sendScreenshotRequest();
    await settle();

    expect(mockWrite).toHaveBeenCalledTimes(1);
    const written = mockWrite.mock.calls[0][0] as MachineMessage;
    expect(written.session_screenshot_failed).toEqual({ session_id: sessionId });
  });

  it('截图成功时不写失败回报（照旧由 sessionScreenshot 事件回报）', async () => {
    mockBrowserService.takeScreenshot.mockResolvedValue('/screenshots/a.jpeg');

    sendScreenshotRequest();
    await settle();

    expect(mockWrite).not.toHaveBeenCalled();
  });
});
