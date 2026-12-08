/**
 * ConnectionCommands.reportUserStorageUsage / cleanupUserData 单元测试（B-09）
 * 未连接时抛错、请求字段（snake_case）、int64 字符串归一成数字、失败透传、超时走 withDeadline
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as grpc from '@grpc/grpc-js';
import { ConnectionCommands } from '../../../../services/machine-grpc/connection-commands.js';
import type { ConnectionPool } from '../../../../services/machine-grpc/connection-pool.js';

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type CallArgs = unknown[];

function createPool(connected: boolean, methods: Record<string, (...args: CallArgs) => void>) {
  return {
    has: vi.fn().mockReturnValue(connected),
    getClient: vi.fn().mockResolvedValue(methods),
  } as unknown as ConnectionPool;
}

/** 记下调用参数的假方法，按预设响应回调 */
function recordingClient(record: CallArgs[], respond: (callback: grpc.requestCallback<unknown>) => void) {
  return (...args: CallArgs) => {
    record.push(args);
    respond(args[args.length - 1] as grpc.requestCallback<unknown>);
  };
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe('ConnectionCommands.reportUserStorageUsage', () => {
  it('机器未连接时抛错，不建连接', async () => {
    const pool = createPool(false, {});
    const commands = new ConnectionCommands(pool);

    await expect(commands.reportUserStorageUsage('machine-9')).rejects.toThrow('机器未连接');
    expect(pool.getClient).not.toHaveBeenCalled();
  });

  it('带 machine_id 元数据发起空请求；int64 字符串归一成数字', async () => {
    const record: CallArgs[] = [];
    const commands = new ConnectionCommands(
      createPool(true, {
        ReportUserStorageUsage: recordingClient(record, (callback) =>
          callback(null, {
            users: [
              {
                user_id: '7',
                sessions_size: '100',
                shared_size: '200',
                sessions_count: 3,
                shared_last_modified_ms: '1700000000000',
              },
            ],
            total_user_data_size: '300',
          })
        ),
      })
    );

    const result = await commands.reportUserStorageUsage('machine-1');

    expect(result.users).toEqual([
      {
        user_id: 7,
        sessions_size: 100,
        shared_size: 200,
        sessions_count: 3,
        shared_last_modified_ms: 1_700_000_000_000,
      },
    ]);
    expect(result.totalUserDataSize).toBe(300);
    const [request, metadata] = record[0] as [Record<string, unknown>, grpc.Metadata];
    expect(request).toEqual({});
    expect(metadata).toBeInstanceOf(grpc.Metadata);
    expect(metadata.get('machine_id')).toEqual(['machine-1']);
  });

  it('机器端回错误（UNIMPLEMENTED）时原样抛出', async () => {
    const failure = Object.assign(new Error('unimplemented'), { code: grpc.status.UNIMPLEMENTED });
    const commands = new ConnectionCommands(
      createPool(true, {
        ReportUserStorageUsage: recordingClient([], (callback) => callback(failure)),
      })
    );

    await expect(commands.reportUserStorageUsage('machine-1')).rejects.toBe(failure);
  });

  it('机器端一直不回时由 withDeadline 兜底：超时错误带 RPC 标签', async () => {
    vi.useFakeTimers();
    try {
      const commands = new ConnectionCommands(createPool(true, { ReportUserStorageUsage: () => undefined }));
      const pending = commands.reportUserStorageUsage('machine-1');

      const assertion = expect(pending).rejects.toThrow(
        'gRPC call timeout: ReportUserStorageUsage machine-1 (30000ms)'
      );
      await vi.advanceTimersByTimeAsync(30000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });
});

describe('ConnectionCommands.cleanupUserData', () => {
  const wireResponse = {
    freed_space: '4096',
    deleted_count: 2,
    skipped_user_ids: ['7'],
    details: [{ user_id: '8', freed_space: '4096', deleted: true }],
  };

  it('请求字段用 snake_case（user_ids / type / older_than_days），响应归一成数字', async () => {
    const record: CallArgs[] = [];
    const commands = new ConnectionCommands(
      createPool(true, {
        CleanupUserData: recordingClient(record, (callback) => callback(null, wireResponse)),
      })
    );

    const result = await commands.cleanupUserData('machine-1', {
      userIds: [8, 9],
      type: 'sessions',
      olderThanDays: undefined,
    });

    expect(result).toEqual({
      freed_space: 4096,
      deleted_count: 2,
      skipped_user_ids: [7],
      details: [{ user_id: 8, freed_space: 4096, deleted: true }],
    });
    const [request] = record[0] as [Record<string, unknown>];
    expect(request).toEqual({ user_ids: [8, 9], type: 'sessions', older_than_days: 0 });
  });

  it('机器未连接时抛错；机器回错误时原样抛出', async () => {
    const notConnected = new ConnectionCommands(createPool(false, {}));
    await expect(notConnected.cleanupUserData('machine-9', { type: 'shared' })).rejects.toThrow('机器未连接');

    const failure = Object.assign(new Error('unimplemented'), { code: grpc.status.UNIMPLEMENTED });
    const failing = new ConnectionCommands(
      createPool(true, {
        CleanupUserData: recordingClient([], (callback) => callback(failure)),
      })
    );
    await expect(failing.cleanupUserData('machine-1', { type: 'shared' })).rejects.toBe(failure);
  });
});
