export interface SystemInfo {
  os: string;
  cpu: string;
  memory: number;
  disk: number;
}

/** 远程浏览器后端里的一个 provider（云端网关注册时自报） */
export interface RemoteProviderInfo {
  name: string;
  kind: string;
  max_concurrent: number;
}

export interface RemoteBackendInfo {
  providers: RemoteProviderInfo[];
}

export interface RegisterRequest {
  machine_id: string;
  name: string;
  ip_address: string;
  grpc_port: number;
  proxy_port: number;
  max_sessions: number;
  system_info?: SystemInfo;
  /**
   * 远程浏览器后端自报（proto optional 消息字段）。
   * proto-loader 实测（src/tests/unit/machine/grpc/remote-backend-proto.test.ts）：
   * 没带 → 键不出现（undefined）；带了但 providers 为空 → { providers: [] }。判断「有没有带」以实测为准。
   */
  remote_backend?: RemoteBackendInfo | null;
  /**
   * 机器健康检查 HTTP 端口自报（管理端取截图按它回源）。proto3 int32：机器端构造时总是填
   * （machineEnv.MACHINE_HEALTH_PORT，默认 9100）；旧机器端不发送时线上是 0，管理端把 0 当「没报」
   */
  health_port: number;
}

export interface RegisterResponse {
  success: boolean;
  message: string;
}

export interface Heartbeat {
  timestamp: number;
  cpu_usage: number;
  memory_usage: number;
  disk_usage?: number;
  active_sessions: number;
  /** 机器上当前存活的会话 ID 列表（旧机器端不发送，此时为 undefined） */
  active_session_ids?: string[];
  /**
   * 与 active_session_ids 同序、同长的会话最后活动时间（Unix 毫秒）；0 表示该会话还没有客户端接入过。
   * 旧机器端不发送，此时为 undefined / 空数组
   */
  session_last_activity_ms?: number[];
  /**
   * 宿主机全局 CPU 使用率（0-100）。管理端只用来在实例数相同的机器之间降权，不参与过载判定（过载只看 cpu_usage）。
   * 旧机器端不发送；proto 里是 double，没发时线上是 0，管理端把 0 当「未知」
   */
  host_cpu_usage?: number;
}

export interface HeartbeatRequest {
  timestamp: number;
}

export interface Viewport {
  width: number;
  height: number;
}

export interface Cookie {
  name: string;
  value: string;
  domain: string;
  path: string;
  expires: number;
  http_only: boolean;
  secure: boolean;
  same_site: string;
}

export interface OriginStorage {
  origin: string;
  localStorage: Array<{ name: string; value: string }>;
}

export interface StorageState {
  cookies: Cookie[];
  origins: OriginStorage[];
}

export interface BrowserOptions {
  user_agent?: string;
  proxy?: string;
  viewport?: Viewport;
  cookies?: string[];
  args?: string[];
  storage_state_path?: string;
  storage_state?: StorageState;
  shared_user_data?: boolean;
  user_data_dir?: string;
  timezone?: string;
  proxy_bypass?: string;
}

export interface LaunchBrowserRequest {
  session_id: string;
  options?: BrowserOptions;
  user_id?: number;
}

export interface SessionResponse {
  session_id: string;
  success: boolean;
  browser_ws_endpoint: string;
  port: number;
  error: string;
  /** 远程浏览器会话才带：provider 名 / 厂商会话 id；本地会话没有（undefined / 空串） */
  remote_provider?: string;
  remote_session_id?: string;
  /**
   * 厂商会话的创建时刻（Unix 毫秒）。两种形态：机器端构造响应时给 number（proto int64 序列化）；
   * 管理端解出来是十进制**字符串**（不是 number、不是 Long 对象）——本仓库两侧 loadSync 都用
   * longs: String（src/machine/grpc/index.ts / src/services/machine-grpc/index.ts），
   * 实测见 remote-backend-proto.test.ts RPT-08。PR-2b 拿它当墙钟起点前要先转 number；PR-2a 不落库
   */
  remote_started_at_ms?: number | string;
}

export interface CloseBrowserRequest {
  session_id: string;
}

/**
 * machine 主动结束会话时带的原因（SessionStatusUpdate.reason）。
 * 取值同时写在 proto、machine 的 request.schema 和 manager 的 schemas 里，改一处要同步另外两处。
 */
export type SessionCloseReason = 'idle_timeout' | 'resource_pressure' | 'remote_disconnected';

export interface SessionStatusUpdate {
  session_id: string;
  status: string;
  error?: string;
  duration: number;
  /** 结束原因。只有 machine 主动回收（空闲超时 / 资源紧张）时才带；普通关闭、断开、出错都没有。线上是自由字符串，可能遇到不认识的值 */
  reason?: string;
}

export interface ReclaimIdleSessionsRequest {
  /** 至少空闲这么久（毫秒）的已连接会话才算候选；proto int64 → 线上是字符串数字 */
  min_idle_ms: number | string;
  /** 最多回收几个（1~100） */
  max_count: number;
}

export interface ReclaimIdleSessionsResponse {
  /** 实际回收掉的会话；每个还会另外通过 Connect 流上报 closed + reason=resource_pressure */
  reclaimed_session_ids: string[];
  /** 已选中、但执行前客户端又有了活动等原因而没有回收的数量 */
  skipped: number;
}

/** 单个用户的磁盘占用（B-09 存储统计上报；int64 字段线上是字符串数字，见各调用方的归一） */
export interface UserStorageUsage {
  user_id: number | string;
  sessions_size: number | string;
  shared_size: number | string;
  sessions_count: number;
  /** 共享目录里最新一个文件的修改时间（Unix 毫秒）；没有共享目录时为 0 */
  shared_last_modified_ms: number | string;
}

export interface ReportUserStorageUsageRequest {}

export interface ReportUserStorageUsageResponse {
  users: UserStorageUsage[];
  /** 整个用户数据根目录的字节数（含不计入任何用户的兼容布局 <root>/sessions/<sessionId>） */
  total_user_data_size: number | string;
}

export interface CleanupUserDataRequest {
  /** 不传 / 空数组 = 所有用户（「清理超过 N 天没用过的共享目录」用） */
  user_ids?: Array<number | string>;
  /** sessions | shared | all */
  type: string;
  /** >0 时只删「目录里最新一个文件的修改时间」早于 N 天前的共享目录；0 = 不过滤。int64 → 线上是字符串数字 */
  older_than_days?: number | string;
}

export interface CleanupUserDataResponse {
  freed_space: number | string;
  deleted_count: number;
  /** 有进行中会话被整户跳过的用户（type 含 sessions 时才可能出现） */
  skipped_user_ids: Array<number | string>;
  /** 按用户的释放明细（管理端清理接口的 details[] 用；旧版机器端不回，按空数组处理） */
  details?: CleanupUserDetail[];
}

export interface CleanupUserDetail {
  user_id: number | string;
  freed_space: number | string;
  deleted: boolean;
}

export interface SessionScreenshot {
  session_id: string;
  screenshot_url: string;
}

/** 会话截图失败回报：机器端截图没成（takeScreenshot 出错）时发送，成功时不发 */
export interface SessionScreenshotFailed {
  session_id: string;
}

export interface CloseBrowserCommand {
  session_id: string;
}

export interface RestartCommand {
  timestamp: number;
}

/**
 * 不在线上传输：proto 的 ManagerMessage oneof 里没有 shutdown 这个分支，
 * manager 发出去序列化后是 0 字节，machine 收到的是空对象。保留类型只是为了不改动 deleteMachine 的现有行为；
 * 要让它真正生效得先补 proto，那属于"删除在线机器会关掉 machine 上所有会话"的行为变更，需要单独决定。
 */
export interface ShutdownCommand {
  timestamp: number;
  permanent: boolean;
}

export interface MachineStatusRequest {
  machine_id: string;
}

export interface MachineStatusResponse {
  machine_id: string;
  online: boolean;
  cpu_usage: number;
  memory_usage: number;
  disk_space?: number;
  active_sessions: number;
  max_sessions: number;
  timestamp: number;
  error?: string;
}

export interface MachineMessage {
  machine_id: string;
  heartbeat?: Heartbeat;
  session_status?: SessionStatusUpdate;
  session_screenshot?: SessionScreenshot;
  session_screenshot_failed?: SessionScreenshotFailed;
}

/** 实时截图命令：machine 截图后通过 MachineMessage.session_screenshot 回报 */
export interface RequestScreenshotCommand {
  session_id: string;
}

// 手写类型，不从 proto 生成：新增分支必须同时写进 machine_service.proto 的 ManagerMessage oneof，
// 否则序列化时会被静默丢掉。哪些分支在线上、哪些不在，见 proto 里 ManagerMessage 上方的说明。
export interface ManagerMessage {
  heartbeat_request?: HeartbeatRequest;
  close_browser?: CloseBrowserCommand;
  restart?: RestartCommand;
  request_screenshot?: RequestScreenshotCommand;
  /** 不在线上传输（proto 里没有这个分支），machine 也没有对应的处理逻辑 */
  shutdown?: ShutdownCommand;
  /** 不在线上传输（proto 里没有这个分支），machine 也没有对应的处理分支 */
  error?: { message: string };
}

export interface TransferFileRequest {
  session_id: string;
  filename: string;
  data: Buffer | Uint8Array;
}

export interface TransferFileResponse {
  success: boolean;
  error: string;
  machine_file_path: string;
  filename: string;
  size: number;
}

export interface DownloadAndInjectFileRequest {
  session_id: string;
  url: string;
  selector: string;
  frame_selector: string;
  filename: string;
  download_timeout: number;
}

export interface InjectFileRequest {
  session_id: string;
  machine_file_path: string;
  selector: string;
  frame_selector: string;
}

export interface FileInjectResponse {
  success: boolean;
  error: string;
  machine_file_path: string;
  filename: string;
  size: number;
}

export interface MachineServiceClient {
  Register(
    request: RegisterRequest,
    metadata: import('@grpc/grpc-js').Metadata,
    callback: (err: import('@grpc/grpc-js').ServiceError | null, response: RegisterResponse) => void
  ): void;
  LaunchBrowser(
    request: LaunchBrowserRequest,
    metadata: import('@grpc/grpc-js').Metadata,
    callback: (err: import('@grpc/grpc-js').ServiceError | null, response: SessionResponse) => void
  ): void;
  CloseBrowser(
    request: CloseBrowserRequest,
    metadata: import('@grpc/grpc-js').Metadata,
    callback: (err: import('@grpc/grpc-js').ServiceError | null, response: SessionStatusUpdate) => void
  ): void;
  GetMachineStatus(
    request: MachineStatusRequest,
    metadata: import('@grpc/grpc-js').Metadata,
    callback: (err: import('@grpc/grpc-js').ServiceError | null, response: MachineStatusResponse) => void
  ): void;
  TransferFile(
    request: TransferFileRequest,
    metadata: import('@grpc/grpc-js').Metadata,
    callback: (err: import('@grpc/grpc-js').ServiceError | null, response: TransferFileResponse) => void
  ): void;
  DownloadAndInjectFile(
    request: DownloadAndInjectFileRequest,
    metadata: import('@grpc/grpc-js').Metadata,
    callback: (err: import('@grpc/grpc-js').ServiceError | null, response: FileInjectResponse) => void
  ): void;
  InjectFile(
    request: InjectFileRequest,
    metadata: import('@grpc/grpc-js').Metadata,
    callback: (err: import('@grpc/grpc-js').ServiceError | null, response: FileInjectResponse) => void
  ): void;
  ReclaimIdleSessions(
    request: ReclaimIdleSessionsRequest,
    metadata: import('@grpc/grpc-js').Metadata,
    callback: (err: import('@grpc/grpc-js').ServiceError | null, response: ReclaimIdleSessionsResponse) => void
  ): void;
  ReportUserStorageUsage(
    request: ReportUserStorageUsageRequest,
    metadata: import('@grpc/grpc-js').Metadata,
    callback: (err: import('@grpc/grpc-js').ServiceError | null, response: ReportUserStorageUsageResponse) => void
  ): void;
  CleanupUserData(
    request: CleanupUserDataRequest,
    metadata: import('@grpc/grpc-js').Metadata,
    callback: (err: import('@grpc/grpc-js').ServiceError | null, response: CleanupUserDataResponse) => void
  ): void;
}

export interface MachineProtoPackage {
  MachineService: {
    service: import('@grpc/grpc-js').ServiceDefinition;
    new (
      address: string,
      credentials: import('@grpc/grpc-js').ChannelCredentials,
      options?: Record<string, unknown>
    ): MachineServiceClient;
  };
}

export type GrpcServiceError = { code: number; message: string };
