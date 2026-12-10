/**
 * 机器端 LaunchBrowser 的 SessionResponse 远端信息用例（云端浏览器池化调度）
 *
 * 远程会话（launch 结果带 remote）→ SessionResponse 带 remote_provider / remote_session_id /
 * remote_started_at_ms（发出创建请求的时刻）；本地会话不带这三个字段。
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as grpc from '@grpc/grpc-js';

const mockBrowserService = vi.hoisted(() => ({
  launchBrowser: vi.fn(),
  closeBrowser: vi.fn().mockResolvedValue(true),
  getActiveSessions: vi.fn().mockReturnValue(0),
}));

vi.mock('../../../../machine/browser.service.js', () => ({ browserService: mockBrowserService }));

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

function launch(request: unknown): Promise<{ err: grpc.ServiceError | null; response: Record<string, unknown> }> {
  const call = { request, metadata: { get: () => [] } } as unknown as grpc.ServerUnaryCall<unknown, unknown>;
  return new Promise((resolve, reject) => {
    try {
      serviceImplementation.LaunchBrowser(call, (err, response) =>
        resolve({ err, response: response as unknown as Record<string, unknown> })
      );
    } catch (error) {
      reject(error);
    }
  });
}

const SESSION_ID = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';

describe('LaunchBrowser SessionResponse 的 remote_* 字段', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('远程会话：带 remote_provider / remote_session_id / remote_started_at_ms（创建请求时刻）', async () => {
    mockBrowserService.launchBrowser.mockResolvedValue({
      browserWSEndpoint: 'wss://example.test/ws',
      port: 0,
      path: '',
      remote: {
        provider: 'cf-free',
        providerSessionId: 'provider-session-abc',
        upstreamWs: 'wss://example.test/ws',
        connectedAt: 1760000005000,
        createRequestedAt: 1760000000000,
      },
    });

    const { err, response } = await launch({ session_id: SESSION_ID, options: {}, user_id: 0 });

    expect(err).toBeNull();
    expect(response.success).toBe(true);
    expect(response.remote_provider).toBe('cf-free');
    expect(response.remote_session_id).toBe('provider-session-abc');
    expect(response.remote_started_at_ms).toBe(1760000000000);
  });

  it('static-ws 这类没有厂商会话 id 的 provider：remote_session_id 回空串', async () => {
    mockBrowserService.launchBrowser.mockResolvedValue({
      browserWSEndpoint: 'ws://192.0.2.1/cdp',
      port: 0,
      path: '',
      remote: {
        provider: 'ws-1',
        upstreamWs: 'ws://192.0.2.1/cdp',
        connectedAt: 1760000005000,
        createRequestedAt: 1760000000000,
      },
    });

    const { response } = await launch({ session_id: SESSION_ID, options: {}, user_id: 0 });

    expect(response.remote_provider).toBe('ws-1');
    expect(response.remote_session_id).toBe('');
    expect(response.remote_started_at_ms).toBe(1760000000000);
  });

  it('本地会话（launch 结果不带 remote）→ 不带三个 remote_* 字段', async () => {
    mockBrowserService.launchBrowser.mockResolvedValue({
      browserWSEndpoint: 'ws://127.0.0.1:9222/devtools/browser/local',
      port: 9222,
      path: '/devtools/browser/local',
    });

    const { response } = await launch({ session_id: SESSION_ID, options: {}, user_id: 0 });

    expect(response.success).toBe(true);
    expect(response).not.toHaveProperty('remote_provider');
    expect(response).not.toHaveProperty('remote_session_id');
    expect(response).not.toHaveProperty('remote_started_at_ms');
  });
});
