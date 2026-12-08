export type {
  BatchReleaseResult,
  MachineOption,
  RefreshStatusResult,
  ReleaseSessionResult,
  SessionDetail,
  SessionItem,
  SessionListData,
  SessionListMeta,
  SessionListQuery,
  SessionStats,
  SessionStatsQuery,
} from './api';

export type SessionConnectionInfo = {
  wsUrl: string | null;
  httpProxyUrl: string | null;
  apiEndpointDisplay: string;
  apiEndpointCopy: string;
  machineIp: string | null;
  proxyPort: string | null;
  sessionPort: string | null;
};

export type SessionConnectionSource = {
  id: string;
  machine_ip: string | null;
  machine_proxy_port: number | null;
  port: number | null;
};
