/**
 * ConnectionCommands.reclaimIdleSessions 单元测试（issue #100）
 * 未连接时抛错、请求字段、失败透传、超时走 withDeadline
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as grpc from '@grpc/grpc-js';
import { ConnectionCommands } from '../../../../services/machine-grpc/connection-commands.js';
import type { ConnectionPool } from '../../../../services/machine-grpc/connection-pool.js';

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

type CallArgs = unknown[];

function createPool(connected: boolean, reclaim: (...args: CallArgs) => void) {
  const client = { ReclaimIdleSessions: reclaim };
  return {
    has: vi.fn().mockReturnValue(connected),
    getClient: vi.fn().mockResolvedValue(client),
  } as unknown as ConnectionPool;
}

describe('ConnectionCommands.reclaimIdleSessions', () => {
  const response = { reclaimed_session_ids: ['s1', 's2'], skipped: 3 };

  /** 记下调用参数的假客户端，按预设响应回调 */
  function recordingClient(record: CallArgs[], respond: (callback: grpc.requestCallback<unknown>) => void) {
    return (...args: CallArgs) => {
      record.push(args);
      respond(args[args.length - 1] as grpc.requestCallback<unknown>);
    };
  }

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('RC-01: 机器未连接时抛错（和 closeBrowser 一致），不建连接', async () => {
    const pool = createPool(false, vi.fn());
    const commands = new ConnectionCommands(pool);

    await expect(commands.reclaimIdleSessions('machine-9', { minIdleMs: 1000, maxCount: 1 })).rejects.toThrow(
      '机器未连接'
    );
    expect(pool.getClient).not.toHaveBeenCalled();
  });

  it('RC-02: 请求带 min_idle_ms（数字）/ max_count 和 machine_id 元数据，返回机器的响应', async () => {
    const record: CallArgs[] = [];
    const commands = new ConnectionCommands(
      createPool(
        true,
        recordingClient(record, (callback) => callback(null, response))
      )
    );

    const result = await commands.reclaimIdleSessions('machine-1', { minIdleMs: 300000, maxCount: 2 });

    expect(result).toEqual(response);
    const [request, metadata] = record[0] as [Record<string, unknown>, grpc.Metadata];
    expect(request).toEqual({ min_idle_ms: 300000, max_count: 2 });
    expect(metadata).toBeInstanceOf(grpc.Metadata);
    expect(metadata.get('machine_id')).toEqual(['machine-1']);
  });

  it('RC-03: 机器端回错误（FAILED_PRECONDITION / UNIMPLEMENTED）时原样抛出', async () => {
    const failure = Object.assign(new Error('idle reclaim disabled'), { code: grpc.status.FAILED_PRECONDITION });
    const commands = new ConnectionCommands(
      createPool(
        true,
        recordingClient([], (callback) => callback(failure))
      )
    );

    await expect(commands.reclaimIdleSessions('machine-1', { minIdleMs: 300000, maxCount: 1 })).rejects.toBe(failure);
  });

  it('RC-04: 机器端一直不回时由 withDeadline 兜底：超时错误带 RPC 标签', async () => {
    vi.useFakeTimers();
    try {
      const commands = new ConnectionCommands(createPool(true, () => undefined));
      const pending = commands.reclaimIdleSessions('machine-1', { minIdleMs: 300000, maxCount: 1 });

      const assertion = expect(pending).rejects.toThrow('gRPC call timeout: ReclaimIdleSessions machine-1 (30000ms)');
      await vi.advanceTimersByTimeAsync(30000);
      await assertion;
    } finally {
      vi.useRealTimers();
    }
  });

  it('RC-05: 成功 / 失败各打一条日志', async () => {
    const { logger } = await import('@shared/utils/logger.js');
    const ok = new ConnectionCommands(
      createPool(
        true,
        recordingClient([], (callback) => callback(null, response))
      )
    );
    await ok.reclaimIdleSessions('machine-1', { minIdleMs: 300000, maxCount: 2 });
    expect(vi.mocked(logger.info)).toHaveBeenCalledWith(expect.stringContaining('machine-1'));

    const failure = Object.assign(new Error('unknown service'), { code: grpc.status.UNIMPLEMENTED });
    const bad = new ConnectionCommands(
      createPool(
        true,
        recordingClient([], (callback) => callback(failure))
      )
    );
    await bad.reclaimIdleSessions('machine-1', { minIdleMs: 300000, maxCount: 1 }).catch(() => undefined);
    expect(vi.mocked(logger.error)).toHaveBeenCalledWith(expect.stringContaining('machine-1'), expect.anything());
  });
});
