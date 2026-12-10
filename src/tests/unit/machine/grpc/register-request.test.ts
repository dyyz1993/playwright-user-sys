/**
 * buildRegisterRequest 单元测试（机器端自报 remote_backend）
 *
 * 远程浏览器后端启用：带 remote_backend.providers，且 max_sessions 收敛到
 * min(MAX_SESSIONS, 各 provider 并发上限之和)；未启用：不带这个字段，行为与从前一致。
 */
import { describe, it, expect, vi } from 'vitest';
import { buildRegisterRequest } from '../../../../machine/grpc/register-request.js';
import type { RemoteBrowserRuntime } from '../../../../machine/remote-browser/config.js';

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

const CONFIG = {
  machineId: 'gateway-1',
  machineName: 'gateway-1',
  grpcPort: 50052,
  proxyPort: 8082,
  maxSessions: 10,
  healthPort: 9102,
};

const SYSTEM_INFO = { os: 'darwin', cpu: 'test-cpu', memory: 1, disk: 1 };

function runtimeOf(providers: Array<{ name: string; kind: 'cloudflare' | 'static-ws'; maxConcurrent: number }>) {
  return {
    providers: providers.map((provider) => ({
      name: provider.name,
      kind: provider.kind,
      maxConcurrent: provider.maxConcurrent,
      activeCount: () => 0,
      canAccept: () => ({ ok: true }),
      createSession: async () => ({ wsEndpoint: 'ws://192.0.2.1/cdp' }),
      closeSession: async () => {},
    })),
    selectProvider: () => {
      throw new Error('not implemented in test');
    },
    findProvider: (name: string) => providers.find((provider) => provider.name === name),
    summary: () => providers.map((provider) => provider.name).join(', '),
  } satisfies RemoteBrowserRuntime;
}

describe('buildRegisterRequest', () => {
  it('远程后端未启用：不带 remote_backend 字段，max_sessions 原样', () => {
    const request = buildRegisterRequest(CONFIG, '192.0.2.10', SYSTEM_INFO, null);

    expect(request.remote_backend).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(request, 'remote_backend')).toBe(false);
    expect(request.max_sessions).toBe(10);
    expect(request.machine_id).toBe('gateway-1');
    expect(request.ip_address).toBe('192.0.2.10');
    expect(request.system_info).toEqual(SYSTEM_INFO);
  });

  it('健康端口随注册上报：config 给 9102 就报 9102', () => {
    const request = buildRegisterRequest(CONFIG, '192.0.2.10', SYSTEM_INFO, null);

    expect(request.health_port).toBe(9102);
  });

  it('健康端口取自 config，不写死：给 9100 报 9100', () => {
    const request = buildRegisterRequest({ ...CONFIG, healthPort: 9100 }, '192.0.2.10', SYSTEM_INFO, null);

    expect(request.health_port).toBe(9100);
  });

  it('远程后端启用：带 providers（name / kind / 并发上限）', () => {
    const runtime = runtimeOf([{ name: 'cf-free', kind: 'cloudflare', maxConcurrent: 3 }]);

    const request = buildRegisterRequest(CONFIG, '192.0.2.20', SYSTEM_INFO, runtime);

    expect(request.remote_backend).toEqual({
      providers: [{ name: 'cf-free', kind: 'cloudflare', max_concurrent: 3 }],
    });
  });

  it('max_sessions = min(MAX_SESSIONS, provider 并发上限之和)：provider 总和更小', () => {
    const runtime = runtimeOf([
      { name: 'cf-free', kind: 'cloudflare', maxConcurrent: 3 },
      { name: 'ws-1', kind: 'static-ws', maxConcurrent: 2 },
    ]);

    const request = buildRegisterRequest(CONFIG, '192.0.2.20', SYSTEM_INFO, runtime);

    expect(request.max_sessions).toBe(5);
  });

  it('max_sessions = min(MAX_SESSIONS, provider 并发上限之和)：MAX_SESSIONS 更小', () => {
    const runtime = runtimeOf([{ name: 'cf-free', kind: 'cloudflare', maxConcurrent: 100 }]);

    const request = buildRegisterRequest({ ...CONFIG, maxSessions: 4 }, '192.0.2.20', SYSTEM_INFO, runtime);

    expect(request.max_sessions).toBe(4);
  });

  it('max_sessions = min(...)：两者相等时取等值', () => {
    const runtime = runtimeOf([{ name: 'ws-1', kind: 'static-ws', maxConcurrent: 6 }]);
    const request = buildRegisterRequest({ ...CONFIG, maxSessions: 6 }, '192.0.2.20', SYSTEM_INFO, runtime);

    expect(request.max_sessions).toBe(6);
  });
});
