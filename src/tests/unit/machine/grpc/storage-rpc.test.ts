/**
 * 机器端 gRPC：ReportUserStorageUsage / CleanupUserData（B-09）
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
  getActiveUserDataDirs: vi.fn(() => new Set<string>()),
}));

const mockStorageUsage = vi.hoisted(() => ({
  reportUserStorageUsage: vi.fn(),
  cleanupUserData: vi.fn(),
}));

vi.mock('../../../../machine/browser.service.js', () => ({ browserService: mockBrowserService }));

vi.mock('../../../../machine/services/storage-usage.service.js', () => mockStorageUsage);

vi.mock('../../../../machine/services/file.service.js', () => ({
  fileService: { storeFile: vi.fn(), downloadFromUrl: vi.fn() },
}));

vi.mock('../../../../machine/services/browser-inject.service.js', () => ({
  browserInjectService: { injectFile: vi.fn() },
}));

vi.mock('../../../../machine/config.js', () => ({
  CONFIG: { tempDir: '/data/playwright/temp' },
  machineEnv: {},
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
import { cleanupUserDataRequestSchema } from '@machine/grpc/request.schema.js';
import type {
  ReportUserStorageUsageRequest,
  ReportUserStorageUsageResponse,
  CleanupUserDataRequest,
  CleanupUserDataResponse,
} from '@shared/types/grpc.js';

type Callback = (_err: grpc.ServiceError | null, _response?: unknown) => void;

function runUnary(
  handler: (_call: grpc.ServerUnaryCall<unknown, unknown>, _callback: Callback) => unknown,
  request: unknown
): Promise<{ err: grpc.ServiceError | null; response: unknown }> {
  const call = { request, metadata: { get: () => [] } } as unknown as grpc.ServerUnaryCall<unknown, unknown>;
  return new Promise((resolve, reject) => {
    try {
      handler(call, (err, response) => resolve({ err, response }));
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
function overTheWire(messageName: string, value: Record<string, unknown>): unknown {
  const MessageType = definition[messageName] as protoLoader.MessageDefinition<unknown>;
  return MessageType.deserialize(Buffer.from(MessageType.serialize(value)), MessageType);
}

function warnTexts(): string[] {
  return mockLogger.warn.mock.calls.map((call) =>
    call.map((part) => (typeof part === 'string' ? part : JSON.stringify(part))).join(' ')
  );
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ReportUserStorageUsage', () => {
  it('把机器端统计映射成 snake_case 响应（数字原样回传）', async () => {
    mockStorageUsage.reportUserStorageUsage.mockResolvedValue({
      users: [
        {
          userId: 7,
          sessionsSize: 1024,
          sharedSize: 4096,
          sessionsCount: 3,
          sharedLastModifiedMs: 1_700_000_000_000,
        },
      ],
      totalUserDataSize: 5120,
      totalUsers: 1,
    });

    const request = overTheWire('machine.ReportUserStorageUsageRequest', {}) as ReportUserStorageUsageRequest;
    const { err, response } = await runUnary(serviceImplementation.ReportUserStorageUsage, request);

    expect(err).toBeNull();
    expect(mockStorageUsage.reportUserStorageUsage).toHaveBeenCalledWith();
    const data = response as ReportUserStorageUsageResponse;
    expect(data.users).toEqual([
      {
        user_id: 7,
        sessions_size: 1024,
        shared_size: 4096,
        sessions_count: 3,
        shared_last_modified_ms: 1_700_000_000_000,
      },
    ]);
    expect(data.total_user_data_size).toBe(5120);
  });

  it('统计服务抛错时回 INTERNAL，不让进程崩', async () => {
    mockStorageUsage.reportUserStorageUsage.mockRejectedValue(new Error('disk boom'));

    const request = overTheWire('machine.ReportUserStorageUsageRequest', {}) as ReportUserStorageUsageRequest;
    const { err } = await runUnary(serviceImplementation.ReportUserStorageUsage, request);

    expect(err).toMatchObject({ code: grpc.status.INTERNAL });
  });
});

describe('CleanupUserData 请求 schema', () => {
  it('线上形态合法（int64 → 字符串、缺省字段带默认值）→ 归一成数字', () => {
    const request = overTheWire('machine.CleanupUserDataRequest', {
      user_ids: ['7', '9'],
      type: 'sessions',
      older_than_days: 0,
    }) as CleanupUserDataRequest;

    const result = cleanupUserDataRequestSchema.safeParse(request);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.user_ids).toEqual([7, 9]);
      expect(result.data.type).toBe('sessions');
      expect(result.data.older_than_days).toBe(0);
    }
  });

  it('路径穿越的 user_ids 被拒（gRPC 端口没有鉴权，字符串必须是十进制数字）', () => {
    const request = overTheWire('machine.CleanupUserDataRequest', {
      user_ids: ['7'],
      type: 'sessions',
      older_than_days: 0,
    }) as CleanupUserDataRequest;

    expect(cleanupUserDataRequestSchema.safeParse({ ...request, user_ids: ['../evil'] }).success).toBe(false);
    expect(cleanupUserDataRequestSchema.safeParse({ ...request, user_ids: ['-1'] }).success).toBe(false);
    expect(cleanupUserDataRequestSchema.safeParse({ ...request, type: 'everything' }).success).toBe(false);
    expect(cleanupUserDataRequestSchema.safeParse({ ...request, older_than_days: 9999 }).success).toBe(false);
  });
});

describe('CleanupUserData handler', () => {
  it('合法请求：透传给机器端服务，带活跃目录集合，响应回 freed_space / deleted_count / skipped_user_ids / details', async () => {
    mockStorageUsage.cleanupUserData.mockResolvedValue({
      freedSpace: 4096,
      deletedCount: 2,
      skippedUserIds: [7],
      details: [
        { userId: 8, freedSpace: 4096, deleted: true },
        { userId: 9, freedSpace: 0, deleted: false },
      ],
    });
    const activeDirs = new Set(['/data/user-data/7/sessions/s1' as unknown as string]);
    mockBrowserService.getActiveUserDataDirs.mockReturnValue(activeDirs);

    const request = overTheWire('machine.CleanupUserDataRequest', {
      user_ids: ['7', '8', '9'],
      type: 'all',
      older_than_days: 0,
    }) as CleanupUserDataRequest;
    const { err, response } = await runUnary(serviceImplementation.CleanupUserData, request);

    expect(err).toBeNull();
    expect(mockStorageUsage.cleanupUserData).toHaveBeenCalledWith({
      userIds: [7, 8, 9],
      type: 'all',
      olderThanDays: undefined,
      activeSessionDirs: activeDirs,
    });
    const data = response as CleanupUserDataResponse;
    expect(data).toEqual({
      freed_space: 4096,
      deleted_count: 2,
      skipped_user_ids: [7],
      details: [
        { user_id: 8, freed_space: 4096, deleted: true },
        { user_id: 9, freed_space: 0, deleted: false },
      ],
    });
  });

  it('older_than_days > 0 时透传为天数；user_ids 为空表示所有用户', async () => {
    mockStorageUsage.cleanupUserData.mockResolvedValue({
      freedSpace: 0,
      deletedCount: 0,
      skippedUserIds: [],
      details: [],
    });

    const request = overTheWire('machine.CleanupUserDataRequest', {
      user_ids: [],
      type: 'shared',
      older_than_days: 30,
    }) as CleanupUserDataRequest;
    const { err } = await runUnary(serviceImplementation.CleanupUserData, request);

    expect(err).toBeNull();
    expect(mockStorageUsage.cleanupUserData).toHaveBeenCalledWith({
      userIds: undefined,
      type: 'shared',
      olderThanDays: 30,
      activeSessionDirs: expect.any(Set),
    });
  });

  it('非法请求（路径穿越 user_ids / 非法 type）回 INVALID_ARGUMENT 且不执行清理、留日志', async () => {
    const request = overTheWire('machine.CleanupUserDataRequest', {
      user_ids: ['../evil'],
      type: 'sessions',
      older_than_days: 0,
    }) as CleanupUserDataRequest;
    const { err } = await runUnary(serviceImplementation.CleanupUserData, request);

    expect(err).toMatchObject({ code: grpc.status.INVALID_ARGUMENT });
    expect(mockStorageUsage.cleanupUserData).not.toHaveBeenCalled();
    expect(warnTexts().some((text) => text.includes('清理用户数据请求参数无效'))).toBe(true);
  });

  it('清理服务抛错时回 INTERNAL', async () => {
    mockStorageUsage.cleanupUserData.mockRejectedValue(new Error('rm boom'));

    const request = overTheWire('machine.CleanupUserDataRequest', {
      user_ids: ['7'],
      type: 'sessions',
      older_than_days: 0,
    }) as CleanupUserDataRequest;
    const { err } = await runUnary(serviceImplementation.CleanupUserData, request);

    expect(err).toMatchObject({ code: grpc.status.INTERNAL });
  });
});
