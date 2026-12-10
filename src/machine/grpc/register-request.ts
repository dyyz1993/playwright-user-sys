import type { RegisterRequest, RemoteBackendInfo, SystemInfo } from '../../shared/types/grpc.js';
import type { MachineConfig } from '../config.js';
import type { RemoteBrowserRuntime } from '../remote-browser/config.js';

/**
 * 拼 gRPC RegisterRequest（机器端 → 管理端）。
 *
 * 远程浏览器后端启用时自报 remote_backend（providers 的 name / kind / 并发上限），
 * 并把 max_sessions 收敛到 min(MAX_SESSIONS, 各 provider 并发上限之和)：管理端的容量视图
 * 要和 provider 的真实上限一致，否则超出的请求到了网关才被拒。没启用时不带这个字段
 * （管理端按「旧机器端」处理，不改动已有的机器类型）。
 */
export function buildRegisterRequest(
  config: Pick<MachineConfig, 'machineId' | 'machineName' | 'grpcPort' | 'proxyPort' | 'maxSessions' | 'healthPort'>,
  ipAddress: string,
  systemInfo: SystemInfo,
  remoteRuntime: RemoteBrowserRuntime | null
): RegisterRequest {
  const request: RegisterRequest = {
    machine_id: config.machineId,
    name: config.machineName,
    ip_address: ipAddress,
    grpc_port: config.grpcPort,
    proxy_port: config.proxyPort,
    max_sessions: config.maxSessions,
    system_info: systemInfo,
    // 健康检查端口自报：管理端取截图按它回源（proto3 int32，缺省在线上是 0 =「没报」）
    health_port: config.healthPort,
  };

  if (remoteRuntime && remoteRuntime.providers.length > 0) {
    const remoteBackend: RemoteBackendInfo = {
      providers: remoteRuntime.providers.map((provider) => ({
        name: provider.name,
        kind: provider.kind,
        max_concurrent: provider.maxConcurrent,
      })),
    };
    request.remote_backend = remoteBackend;
    const providerCapacity = remoteBackend.providers.reduce((sum, provider) => sum + provider.max_concurrent, 0);
    request.max_sessions = Math.min(config.maxSessions, providerCapacity);
  }

  return request;
}
