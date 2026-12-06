/**
 * 机器端 gRPC：ReclaimIdleSessions（#100，资源紧张时管理端发起的提前回收）
 * 入参走一遍真实的 proto 序列化 / 反序列化（int64 → 字符串、缺省字段带默认值）。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as grpc from '@grpc/grpc-js';
import * as protoLoader from '@grpc/proto-loader';
import { fileURLToPath } from 'url';

const mockBrowserService = vi.hoisted(() => ({
  closeBrowser: vi.fn().mockResolvedValue(true),
  launchBrowser: vi.fn(),
  getActiveSessions: vi.fn().mockReturnValue(0),
  reclaimIdleSessions: vi.fn(),
}));

vi.mock('../../../../machine/browser.service.js', () => ({ browserService: mockBrowserService }));

vi.mock('../../../../machine/services/file.service.js', () => ({
  fileService: { storeFile: vi.fn(), downloadFromUrl: vi.fn() },
}));

vi.mock('../../../../machine/services/browser-inject.service.js', () => ({
  browserInjectService: { injectFile: vi.fn() },
}));

vi.mock('../../../../machine/config.js', () => ({
  CONFIG: { tempDir: '/data/playwright/temp' },
}));

vi.mock('../../../../machine/health.service.js', () => ({ setGrpcConnected: vi.fn() }));
vi.mock('../../../../machine/grpc/system-info.js', () => ({
  getCpuUsage: vi.fn().mockReturnValue(10),
  getCpuUsages: vi.fn().mockReturnValue({ cpu: 10, hostCpu: 10 }),
  getMemoryUsage: vi.fn().mockReturnValue(20),
  getDiskUsage: vi.fn().mockResolvedValue(30),
}));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

import { serviceImplementation } from '@machine/grpc/service-handlers.js';
import { reclaimIdleSessionsRequestSchema } from '@machine/grpc/request.schema.js';
import type { ReclaimIdleSessionsRequest, ReclaimIdleSessionsResponse } from '@shared/types/grpc.js';

type Callback = (_err: grpc.ServiceError | null, _response?: unknown) => void;

function run(request: unknown): Promise<{ err: grpc.ServiceError | null; response: unknown }> {
  const call = { request, metadata: { get: () => [] } } as unknown as grpc.ServerUnaryCall<
    ReclaimIdleSessionsRequest,
    ReclaimIdleSessionsResponse
  >;
  return new Promise((resolve, reject) => {
    try {
      serviceImplementation.ReclaimIdleSessions(call, (err, response) => resolve({ err, response }));
    } catch (error) {
      reject(error);
    }
  });
}

const protoPath = fileURLToPath(new URL('../../../../shared/protos/machine_service.proto', import.meta.url));
const definition = protoLoader.loadSync(protoPath, {
  keepCase: true,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true,
});

/** 和线上一致：经过 proto 序列化再反序列化 */
function overTheWire(value: Record<string, unknown>): ReclaimIdleSessionsRequest {
  const MessageType = definition[
    'machine.ReclaimIdleSessionsRequest'
  ] as protoLoader.MessageDefinition<ReclaimIdleSessionsRequest>;
  return MessageType.deserialize(Buffer.from(MessageType.serialize(value)), MessageType) as ReclaimIdleSessionsRequest;
}

function logTexts(level: 'info' | 'warn'): string[] {
  return mockLogger[level].mock.calls.map((call) =>
    call.map((part) => (typeof part === 'string' ? part : JSON.stringify(part))).join(' ')
  );
}

function warnTexts(): string[] {
  return logTexts('warn');
}

function infoTexts(): string[] {
  return logTexts('info');
}

beforeEach(() => {
  vi.clearAllMocks();
  mockBrowserService.reclaimIdleSessions.mockReset();
  mockBrowserService.reclaimIdleSessions.mockResolvedValue({
    reclaimed: [],
    skipped: 0,
    effectiveMinIdleMs: 300_000,
    disabled: false,
  });
});

describe('reclaimIdleSessionsRequestSchema', () => {
  it('GS-01: 线上形态合法（int64 → 字符串）→ 解析成数字', () => {
    const result = reclaimIdleSessionsRequestSchema.safeParse(overTheWire({ min_idle_ms: '300000', max_count: 5 }));
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({ min_idle_ms: 300_000, max_count: 5 });
    }
  });

  it('GS-02: 边界值 1000 / 86400000 毫秒、1 / 100 个都合法', () => {
    for (const [min, max] of [
      [1000, 1],
      [86_400_000, 100],
    ]) {
      expect(
        reclaimIdleSessionsRequestSchema.safeParse(overTheWire({ min_idle_ms: String(min), max_count: max })).success
      ).toBe(true);
    }
  });

  it.each([
    ['没传 min_idle_ms（线上是 "0"）', { min_idle_ms: '0', max_count: 5 }],
    ['min_idle_ms = 999（不到 1 秒）', { min_idle_ms: '999', max_count: 5 }],
    ['min_idle_ms = 86400001（超过 24 小时）', { min_idle_ms: '86400001', max_count: 5 }],
    ['min_idle_ms 不是数字', { min_idle_ms: 'soon', max_count: 5 }],
    ['min_idle_ms 是十六进制写法', { min_idle_ms: '0x10', max_count: 5 }],
    ['没传 max_count（线上是 0）', { min_idle_ms: '300000', max_count: 0 }],
    ['max_count = 101', { min_idle_ms: '300000', max_count: 101 }],
    ['max_count 是负数', { min_idle_ms: '300000', max_count: -1 }],
  ])('GS-03: %s → 不合法', (_label, value) => {
    const result = reclaimIdleSessionsRequestSchema.safeParse(overTheWire(value));
    expect(result.success, JSON.stringify(value)).toBe(false);
  });

  it('GS-04: 小数 / 十六进制这类不是十进制整数的写法不合法（不过线，直接测 schema）', () => {
    // 过一遍 proto 的话 int64 会被序列化层取整，所以这里直接喂 schema
    for (const min of ['1500.5', '0x10', 'soon', '', NaN, Infinity]) {
      expect(reclaimIdleSessionsRequestSchema.safeParse({ min_idle_ms: min, max_count: 5 }).success, String(min)).toBe(
        false
      );
    }
    for (const max of [1.5, NaN, Infinity]) {
      expect(reclaimIdleSessionsRequestSchema.safeParse({ min_idle_ms: '300000', max_count: max }).success).toBe(false);
    }
  });
});

describe('machine gRPC service-handlers —— ReclaimIdleSessions', () => {
  it('GH-01: 合法请求 → 调 browserService.reclaimIdleSessions({ minIdleMs, maxCount })，返回回收列表和跳过数', async () => {
    mockBrowserService.reclaimIdleSessions.mockResolvedValue({
      reclaimed: ['sess-a', 'sess-b'],
      skipped: 1,
      effectiveMinIdleMs: 300_000,
      disabled: false,
    });

    const { err, response } = await run(overTheWire({ min_idle_ms: '300000', max_count: 3 }));

    expect(err).toBeNull();
    expect(response).toEqual({ reclaimed_session_ids: ['sess-a', 'sess-b'], skipped: 1 });
    expect(mockBrowserService.reclaimIdleSessions).toHaveBeenCalledTimes(1);
    expect(mockBrowserService.reclaimIdleSessions).toHaveBeenCalledWith({ minIdleMs: 300_000, maxCount: 3 });
  });

  it('GH-02: 没有可回收的会话 → 空列表、skipped 0', async () => {
    const { err, response } = await run(overTheWire({ min_idle_ms: '600000', max_count: 10 }));

    expect(err).toBeNull();
    expect(response).toEqual({ reclaimed_session_ids: [], skipped: 0 });
  });

  it('GH-03: 不合法入参 → INVALID_ARGUMENT，不调用回收', async () => {
    const { err, response } = await run(overTheWire({ min_idle_ms: '0', max_count: 5 }));

    expect(err?.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(err?.message).toContain('提前回收请求');
    expect(err?.message).toContain('min_idle_ms');
    expect(response).toBeUndefined();
    expect(mockBrowserService.reclaimIdleSessions).not.toHaveBeenCalled();
  });

  it('GH-04: 本机关闭了空闲回收 → FAILED_PRECONDITION', async () => {
    mockBrowserService.reclaimIdleSessions.mockResolvedValue({
      reclaimed: [],
      skipped: 0,
      effectiveMinIdleMs: 300_000,
      disabled: true,
    });

    const { err, response } = await run(overTheWire({ min_idle_ms: '300000', max_count: 5 }));

    expect(err?.code).toBe(grpc.status.FAILED_PRECONDITION);
    expect(err?.message).toBe('本机已关闭空闲回收 (SESSION_ACTIVITY_TIMEOUT=0)');
    expect(response).toBeUndefined();
  });

  it('GH-05: 请求阈值低于本机下限 → 日志里能看出按下限（effectiveMinIdleMs）执行', async () => {
    const { err } = await run(overTheWire({ min_idle_ms: '60000', max_count: 5 }));

    expect(err).toBeNull();
    expect(mockBrowserService.reclaimIdleSessions).toHaveBeenCalledWith({ minIdleMs: 60_000, maxCount: 5 });
    // 一个都没回收：只打 info，不刷 warn
    const text = infoTexts().at(-1) ?? '';
    expect(text).toContain('300000');
    expect(text).toContain('60000');
    expect(warnTexts()).toEqual([]);
  });

  it('GH-06: 成功时打一条 warn 日志（阈值、回收了哪些、跳过几个）', async () => {
    mockBrowserService.reclaimIdleSessions.mockResolvedValue({
      reclaimed: ['sess-a', 'sess-b'],
      skipped: 2,
      effectiveMinIdleMs: 600_000,
      disabled: false,
    });

    await run(overTheWire({ min_idle_ms: '600000', max_count: 5 }));

    const warn = warnTexts().at(-1) ?? '';
    expect(warn).toContain('600000');
    expect(warn).toContain('sess-a');
    expect(warn).toContain('sess-b');
    expect(warn).toMatch(/跳过\D*2/);
  });

  it('GH-07: 回收过程抛错 → INTERNAL', async () => {
    mockBrowserService.reclaimIdleSessions.mockRejectedValue(new Error('disk on fire'));

    const { err, response } = await run(overTheWire({ min_idle_ms: '300000', max_count: 5 }));

    expect(err?.code).toBe(grpc.status.INTERNAL);
    expect(err?.message).toBe('disk on fire');
    expect(response).toBeUndefined();
    expect(mockLogger.error).toHaveBeenCalled();
  });

  it('GH-08: 请求体是 null / undefined（不会发生，但 gRPC 端口没鉴权）→ INVALID_ARGUMENT 而不是抛错', async () => {
    const { err } = await run(null);

    expect(err?.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(mockBrowserService.reclaimIdleSessions).not.toHaveBeenCalled();
  });
});
