/**
 * ConnectionPool / MachineConnectionManager 的离线处理单元测试（issue #69）
 *
 * - 同一台机器重建流（add 替换）不是离线，不能触发离线处理
 * - remove 幂等：池里没有这台机器时直接返回
 * - 旧流迟到的 end 事件不能把新流摘掉
 * - remove 时调用统一的离线会话结算
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { EventEmitter } from 'events';

vi.mock('../../../../models/machine.model.js', () => ({
  MachineModel: {
    update: vi.fn().mockResolvedValue(undefined),
    findById: vi.fn(),
  },
}));

vi.mock('../../../../services/machine-offline.service.js', () => ({
  handleMachineOfflineSessions: vi.fn().mockResolvedValue(0),
}));

vi.mock('../../../../services/memory-store.service.js', () => ({
  memoryStore: {
    markMachineOffline: vi.fn(),
  },
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  },
}));

type Call = EventEmitter & { end: ReturnType<typeof vi.fn>; write: ReturnType<typeof vi.fn> };

function createMockCall(): Call {
  const call = new EventEmitter() as Call;
  call.end = vi.fn();
  call.write = vi.fn();
  return call;
}

describe('ConnectionPool 离线处理', () => {
  let ConnectionPool: new () => import('../../../../services/machine-grpc/connection-pool.js').ConnectionPool;
  let MachineModel: ReturnType<typeof vi.fn>;
  let handleMachineOfflineSessions: ReturnType<typeof vi.fn>;
  let memoryStore: Record<string, ReturnType<typeof vi.fn>>;

  beforeEach(async () => {
    vi.clearAllMocks();
    ConnectionPool = (await import('../../../../services/machine-grpc/connection-pool.js')).ConnectionPool;
    MachineModel = (await import('../../../../models/machine.model.js')).MachineModel;
    handleMachineOfflineSessions = (await import('../../../../services/machine-offline.service.js'))
      .handleMachineOfflineSessions;
    memoryStore = (await import('../../../../services/memory-store.service.js')).memoryStore;
  });

  it('add 替换已有连接：只结束旧连接并覆盖，不触发离线处理', () => {
    const pool = new ConnectionPool();
    const oldCall = createMockCall();
    const newCall = createMockCall();

    pool.add('m1', oldCall as never);
    pool.add('m1', newCall as never);

    expect(oldCall.end).toHaveBeenCalledTimes(1);
    expect(pool.get('m1')).toBe(newCall);
    expect(pool.has('m1')).toBe(true);
    // 不该发生的事：重建流不是离线
    expect(MachineModel.update).not.toHaveBeenCalled();
    expect(handleMachineOfflineSessions).not.toHaveBeenCalled();
    expect(memoryStore.markMachineOffline).not.toHaveBeenCalled();
  });

  it('add 替换时旧连接 end 抛错不影响新连接', () => {
    const pool = new ConnectionPool();
    const oldCall = createMockCall();
    oldCall.end.mockImplementation(() => {
      throw new Error('already ended');
    });
    const newCall = createMockCall();

    expect(() => {
      pool.add('m1', oldCall as never);
      pool.add('m1', newCall as never);
    }).not.toThrow();
    expect(pool.get('m1')).toBe(newCall);
    expect(handleMachineOfflineSessions).not.toHaveBeenCalled();
  });

  it('remove 时标记离线并调用统一的离线会话结算', async () => {
    const pool = new ConnectionPool();
    const call = createMockCall();
    pool.add('m1', call as never);

    await pool.remove('m1');

    expect(call.end).toHaveBeenCalledTimes(1);
    expect(pool.has('m1')).toBe(false);
    expect(MachineModel.update).toHaveBeenCalledWith('m1', { status: 'offline' });
    expect(memoryStore.markMachineOffline).toHaveBeenCalledWith('m1');
    expect(handleMachineOfflineSessions).toHaveBeenCalledTimes(1);
    expect(handleMachineOfflineSessions).toHaveBeenCalledWith('m1', '机器离线：连接断开');
    // 顺序：先标离线，再结算会话
    expect(MachineModel.update.mock.invocationCallOrder[0]).toBeLessThan(
      handleMachineOfflineSessions.mock.invocationCallOrder[0]
    );
  });

  it('remove 幂等：池里没有这台机器时直接返回（end 与 error 各触发一次不重复处理）', async () => {
    const pool = new ConnectionPool();
    const call = createMockCall();
    pool.add('m1', call as never);

    await pool.remove('m1');
    await pool.remove('m1');
    await pool.remove('never-existed');

    expect(call.end).toHaveBeenCalledTimes(1);
    expect(MachineModel.update).toHaveBeenCalledTimes(1);
    expect(memoryStore.markMachineOffline).toHaveBeenCalledTimes(1);
    expect(handleMachineOfflineSessions).toHaveBeenCalledTimes(1);
  });

  it('remove 时离线结算抛错不向外抛', async () => {
    const pool = new ConnectionPool();
    pool.add('m1', createMockCall() as never);
    handleMachineOfflineSessions.mockRejectedValueOnce(new Error('settle failed'));

    await expect(pool.remove('m1')).resolves.toBeUndefined();
    expect(pool.has('m1')).toBe(false);
  });

  it('remove 时 call.end 抛错仍然完成离线处理', async () => {
    const pool = new ConnectionPool();
    const call = createMockCall();
    call.end.mockImplementation(() => {
      throw new Error('stream broken');
    });
    pool.add('m1', call as never);

    await pool.remove('m1');

    expect(pool.has('m1')).toBe(false);
    expect(MachineModel.update).toHaveBeenCalledWith('m1', { status: 'offline' });
    expect(handleMachineOfflineSessions).toHaveBeenCalledWith('m1', '机器离线：连接断开');
  });
});

describe('MachineConnectionManager 连接事件', () => {
  type Stream = Parameters<
    InstanceType<
      typeof import('../../../../services/machine-grpc/connection-manager.js').MachineConnectionManager
    >['addConnection']
  >[1];

  let MachineConnectionManager: new () => InstanceType<
    typeof import('../../../../services/machine-grpc/connection-manager.js').MachineConnectionManager
  >;
  let handleMachineOfflineSessions: ReturnType<typeof vi.fn>;
  let MachineModel: ReturnType<typeof vi.fn>;

  beforeEach(async () => {
    vi.clearAllMocks();
    MachineConnectionManager = (await import('../../../../services/machine-grpc/connection-manager.js'))
      .MachineConnectionManager;
    handleMachineOfflineSessions = (await import('../../../../services/machine-offline.service.js'))
      .handleMachineOfflineSessions;
    MachineModel = (await import('../../../../models/machine.model.js')).MachineModel;
  });

  it('当前连接触发 end：移除并走离线处理', async () => {
    const cm = new MachineConnectionManager();
    const call = createMockCall();
    cm.addConnection('m1', call as unknown as Stream);

    call.emit('end');
    await vi.waitFor(() => {
      expect(handleMachineOfflineSessions).toHaveBeenCalledWith('m1', '机器离线：连接断开');
    });

    expect(cm.isConnected('m1')).toBe(false);
  });

  it('当前连接触发 error：移除并走离线处理', async () => {
    const cm = new MachineConnectionManager();
    const call = createMockCall();
    cm.addConnection('m1', call as unknown as Stream);

    call.emit('error', new Error('stream reset'));
    await vi.waitFor(() => {
      expect(handleMachineOfflineSessions).toHaveBeenCalledWith('m1', '机器离线：连接断开');
    });

    expect(cm.isConnected('m1')).toBe(false);
  });

  it('end 与 error 各触发一次只处理一次', async () => {
    const cm = new MachineConnectionManager();
    const call = createMockCall();
    cm.addConnection('m1', call as unknown as Stream);
    // addConnection 会把机器标为在线，不计入
    MachineModel.update.mockClear();

    call.emit('end');
    call.emit('error', new Error('closed'));
    await vi.waitFor(() => {
      expect(handleMachineOfflineSessions).toHaveBeenCalledTimes(1);
    });

    expect(MachineModel.update).toHaveBeenCalledTimes(1);
  });

  it('旧流迟到的 end 事件不能把新流摘掉', async () => {
    const cm = new MachineConnectionManager();
    const oldCall = createMockCall();
    const newCall = createMockCall();

    cm.addConnection('m1', oldCall as unknown as Stream);
    cm.addConnection('m1', newCall as unknown as Stream);
    // addConnection 会把机器标为在线，这里只关心之后是否被错误地标成离线
    MachineModel.update.mockClear();

    oldCall.emit('end');
    oldCall.emit('error', new Error('replaced'));

    // 给异步处理器机会执行
    await new Promise((resolve) => setTimeout(resolve, 20));

    expect(cm.isConnected('m1')).toBe(true);
    expect(cm.getConnection('m1')).toBe(newCall);
    expect(MachineModel.update).not.toHaveBeenCalled();
    expect(handleMachineOfflineSessions).not.toHaveBeenCalled();
  });

  it('新流自己的 end 事件仍然生效', async () => {
    const cm = new MachineConnectionManager();
    const oldCall = createMockCall();
    const newCall = createMockCall();

    cm.addConnection('m1', oldCall as unknown as Stream);
    cm.addConnection('m1', newCall as unknown as Stream);
    MachineModel.update.mockClear();

    oldCall.emit('end');
    newCall.emit('end');

    await vi.waitFor(() => {
      expect(handleMachineOfflineSessions).toHaveBeenCalledTimes(1);
    });

    expect(cm.isConnected('m1')).toBe(false);
  });
});
