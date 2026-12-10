/**
 * 管理端 Register 的健康端口（health_port）落库用例（截图回源 FIX-E）。
 *
 * 机器自报的健康检查 HTTP 端口注册时上报，管理端落库后给截图接口回源用：
 * - 新注册必写：带了落库，没带落 null（proto3 int32 缺省在线上是 0，schema 已归一成 undefined）；
 * - 重新注册不冲掉：机器端自报了才覆盖，没自报（旧机器端）保持已有值 —— 与 backend_type / remote_providers 同口径。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as grpc from '@grpc/grpc-js';

const mockMachineModel = vi.hoisted(() => ({
  findById: vi.fn(),
  update: vi.fn(),
  register: vi.fn(),
}));

vi.mock('../../../../models/machine.model.js', () => ({ MachineModel: mockMachineModel }));

const mockMemoryStore = vi.hoisted(() => ({
  memoryStore: { updateMachineStatus: vi.fn() },
}));

vi.mock('../../../../services/memory-store.service.js', () => mockMemoryStore);

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

import { serviceImplementation } from '../../../../services/machine-grpc/service-handlers.js';

function register(request: unknown): Promise<void> {
  const call = { request, metadata: { get: () => [] } } as unknown as grpc.ServerUnaryCall<unknown, unknown>;
  return new Promise((resolve, reject) => {
    serviceImplementation.Register(call, (err) => (err ? reject(err) : resolve()));
  });
}

const BASE_REQUEST = {
  machine_id: 'test-machine-a',
  name: 'test-machine-a',
  ip_address: '10.0.0.5',
  grpc_port: 50052,
  proxy_port: 8082,
  max_sessions: 5,
};

describe('管理端 Register：health_port 落库', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMachineModel.findById.mockResolvedValue(null);
    mockMachineModel.register.mockResolvedValue({});
    mockMachineModel.update.mockResolvedValue({});
  });

  it('新机器带 health_port: 9102：落库 9102', async () => {
    await register({ ...BASE_REQUEST, health_port: 9102 });

    expect(mockMachineModel.register).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'test-machine-a',
        healthPort: 9102,
      })
    );
  });

  it('新机器不带 health_port（旧机器端，proto 缺省归一成 undefined）：落库 null', async () => {
    await register({ ...BASE_REQUEST });

    expect(mockMachineModel.register).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'test-machine-a',
        healthPort: null,
      })
    );
  });

  it('已有机器重新注册带 health_port: 9102：update 覆盖成 9102', async () => {
    mockMachineModel.findById.mockResolvedValue({ id: 'test-machine-a', healthPort: 9100 });

    await register({ ...BASE_REQUEST, health_port: 9102 });

    expect(mockMachineModel.update).toHaveBeenCalledWith(
      'test-machine-a',
      expect.objectContaining({
        healthPort: 9102,
      })
    );
  });

  it('重新注册带 9102 之后再不带（回到旧机器端）：update 不带 healthPort 键，已有值不被冲掉', async () => {
    mockMachineModel.findById.mockResolvedValue({ id: 'test-machine-a', healthPort: 9102 });

    await register({ ...BASE_REQUEST, health_port: 9102 });
    await register({ ...BASE_REQUEST });

    const updates = vi.mocked(mockMachineModel.update).mock.calls.map((call) => call[1] as Record<string, unknown>);
    expect(updates[0]).toEqual(expect.objectContaining({ healthPort: 9102 }));
    expect(updates[1]).not.toHaveProperty('healthPort');
  });

  it('health_port 非法（负数）：注册请求被拒（INVALID_ARGUMENT），不写库', async () => {
    const call = {
      request: { ...BASE_REQUEST, health_port: -1 },
      metadata: { get: () => [] },
    } as unknown as grpc.ServerUnaryCall<unknown, unknown>;

    const result = await new Promise<{ code?: number }>((resolve) => {
      serviceImplementation.Register(call, (err) => resolve(err as { code?: number }));
    });

    expect(result.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(mockMachineModel.register).not.toHaveBeenCalled();
    expect(mockMachineModel.update).not.toHaveBeenCalled();
  });
});
