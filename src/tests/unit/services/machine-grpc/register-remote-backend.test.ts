/**
 * 管理端 Register 的机器类型自报用例（云端浏览器池化调度）
 *
 * 三种情况对 backend_type / remote_providers / scheduling_tier 的影响：
 * - 带了且 providers 非空 → remote + providers 落库；第一次见到的机器落兜底档
 * - 带了且为空 → local、providers 清空（明确自报本地）
 * - 没带（旧机器端）→ 这两列都不动
 * 重新注册不冲掉管理员改过的档位。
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
  machine_id: 'gateway-1',
  name: 'gateway-1',
  ip_address: '192.0.2.20',
  grpc_port: 50052,
  proxy_port: 8082,
  max_sessions: 5,
};

describe('管理端 Register：remote_backend 自报', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockMachineModel.findById.mockResolvedValue(null);
    mockMachineModel.register.mockResolvedValue({});
    mockMachineModel.update.mockResolvedValue({});
  });

  it('带了且 providers 非空、新机器：backend remote + providers 落库 + 档位 fallback', async () => {
    await register({
      ...BASE_REQUEST,
      remote_backend: { providers: [{ name: 'cf-free', kind: 'cloudflare', max_concurrent: 3 }] },
    });

    expect(mockMachineModel.register).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'gateway-1',
        backendType: 'remote',
        schedulingTier: 'fallback',
        remoteProvidersJson: JSON.stringify([{ name: 'cf-free', kind: 'cloudflare', maxConcurrent: 3 }]),
      })
    );
  });

  it('带了且为空（明确自报本地）、新机器：backend local、providers 清空、档位走默认', async () => {
    await register({ ...BASE_REQUEST, remote_backend: { providers: [] } });

    expect(mockMachineModel.register).toHaveBeenCalledWith(
      expect.objectContaining({
        backendType: 'local',
        remoteProvidersJson: null,
      })
    );
    // 本地机器不写 schedulingTier（走列默认 primary）
    const arg = vi.mocked(mockMachineModel.register).mock.calls[0][0] as Record<string, unknown>;
    expect(arg).not.toHaveProperty('schedulingTier');
  });

  it('没带 remote_backend（旧机器端）、新机器：不写 backendType / remoteProviders / schedulingTier', async () => {
    await register({ ...BASE_REQUEST });

    const arg = vi.mocked(mockMachineModel.register).mock.calls[0][0] as Record<string, unknown>;
    expect(arg).not.toHaveProperty('backendType');
    expect(arg).not.toHaveProperty('remoteProvidersJson');
    expect(arg).not.toHaveProperty('schedulingTier');
  });

  it('已有的云端网关重新注册（带且非空）：更新 backendType / providers，但不碰 schedulingTier', async () => {
    mockMachineModel.findById.mockResolvedValue({ id: 'gateway-1', schedulingTier: 'fallback' });

    await register({
      ...BASE_REQUEST,
      remote_backend: { providers: [{ name: 'cf-free', kind: 'cloudflare', max_concurrent: 3 }] },
    });

    const arg = vi.mocked(mockMachineModel.update).mock.calls[0][1] as Record<string, unknown>;
    expect(arg).toEqual(
      expect.objectContaining({
        backendType: 'remote',
        remoteProvidersJson: JSON.stringify([{ name: 'cf-free', kind: 'cloudflare', maxConcurrent: 3 }]),
      })
    );
    expect(arg).not.toHaveProperty('schedulingTier');
  });

  it('旧机器端重新注册已存在的机器：update 不带 backendType / remoteProvidersJson（不动已有值）', async () => {
    mockMachineModel.findById.mockResolvedValue({ id: 'machine-a', schedulingTier: 'primary' });

    await register({ ...BASE_REQUEST, machine_id: 'machine-a', name: 'machine-a' });

    const arg = vi.mocked(mockMachineModel.update).mock.calls[0][1] as Record<string, unknown>;
    expect(arg).not.toHaveProperty('backendType');
    expect(arg).not.toHaveProperty('remoteProvidersJson');
  });

  it('管理员把网关改成主力档后重新注册：档位仍是主力（不被冲掉）', async () => {
    mockMachineModel.findById.mockResolvedValue({ id: 'gateway-1', schedulingTier: 'primary' });

    await register({
      ...BASE_REQUEST,
      remote_backend: { providers: [{ name: 'cf-free', kind: 'cloudflare', max_concurrent: 3 }] },
    });

    const arg = vi.mocked(mockMachineModel.update).mock.calls[0][1] as Record<string, unknown>;
    expect(arg).not.toHaveProperty('schedulingTier');
  });

  it('remote_backend 内容非法（providers 元素缺 name）：注册请求被拒（INVALID_ARGUMENT）', async () => {
    const call = {
      request: {
        ...BASE_REQUEST,
        remote_backend: { providers: [{ kind: 'cloudflare', max_concurrent: 3 }] },
      },
      metadata: { get: () => [] },
    } as unknown as grpc.ServerUnaryCall<unknown, unknown>;

    const result = await new Promise<{ code?: number }>((resolve) => {
      serviceImplementation.Register(call, (err) => resolve(err as { code?: number }));
    });

    expect(result.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(mockMachineModel.register).not.toHaveBeenCalled();
  });
});
