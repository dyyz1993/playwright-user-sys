import type { Browser } from 'puppeteer-core';
import type { BrowserFingerprintWithHeaders } from 'fingerprint-generator';

declare global {
  interface Window {
    _mouseTrackingInjected?: boolean;
    updateMousePosition?: (_x: number, _y: number, _viewportWidth: number, _viewportHeight: number) => void;
    __fileInputClickEvent?: {
      timestamp: number;
      accept: string | null;
      multiple: boolean;
    } | null;
    __clipboardContent?: string;
    handleFiles?: (files: FileList) => void;
  }
}

export interface SessionConfig {
  fps?: number;
  clip?: { x: number; y: number; width: number; height: number } | null;
  interactionMode?: 'general_navigation' | 'captcha_slider' | 'form_input' | string;
  touchMode?: 'touchpad' | 'touch';
  remoteCursor?: boolean;
  remoteCursorPreview?: boolean;
  remoteCursorCalibrated?: boolean;

  uploadStates?: {
    [filename: string]: {
      filePath: string;
      fileName: string;
      totalChunks: number;
      receivedChunks: number;
      fileSize: number;
    };
  };
}

export interface RemoteCursorCalibrationChallenge {
  nonce: string;
  x: number;
  y: number;
  index: number;
  total: number;
  expiresAt: number;
}

export type RemoteCursorCalibrationResult =
  | { status: 'pending'; challenge: RemoteCursorCalibrationChallenge }
  | { status: 'next'; challenge: RemoteCursorCalibrationChallenge }
  | { status: 'completed' }
  | { status: 'failed'; reason: 'expired' | 'page_error' | 'cancelled' };

export interface BrowserOptions {
  userAgent?: string;
  proxy?: string;
  proxyBypass?: string;
  viewport?: { width: number; height: number };
  /** 追加的 Chromium 启动参数。只能来自 gRPC 入口校验后的白名单结果（见 grpc/launch-request.schema.ts） */
  args?: string[];
  defaultViewport?: { width: number; height: number };
  headless?: boolean;
  timezone?: string;
  fingerprintOptions?: {
    enabled?: boolean;
    devices?: ('desktop' | 'mobile')[];
    operatingSystems?: ('windows' | 'macos' | 'linux' | 'android' | 'ios')[];
    browsers?: ('chrome' | 'firefox' | 'safari' | 'edge')[];
  };

  storageStatePath?: string;

  storageState?: {
    cookies?: Array<{
      name: string;
      value: string;
      domain: string;
      path: string;
      expires?: number;
      httpOnly?: boolean;
      secure?: boolean;
      sameSite?: 'Strict' | 'Lax' | 'None';
    }>;
    origins?: Array<{
      origin: string;
      localStorage: Array<{ name: string; value: string }>;
    }>;
  };

  sharedUserData?: boolean;

  /**
   * 仅内部使用：由 launchBrowser 按 userId / sessionId 推导后写入，再交给 Puppeteer。
   * 绝不接受外部传入的路径——关闭会话时会对这个目录做递归删除。
   */
  userDataDir?: string;
}

export interface BrowserLaunchOptions extends BrowserOptions {
  sessionConfig?: Partial<SessionConfig>;
  /** 会话归属的用户，用来推导用户数据目录 */
  userId?: number;
}

export interface BrowserInstance {
  browserWSEndpoint: string;
  /** 本机 CDP 端口；远程会话没有本机端口，固定为 0 */
  port: number;
  /** 本机 CDP 路径；远程会话没有本机端点，固定为空串 */
  path: string;
  screenshotUrl?: string;
  /** 远程浏览器会话的远端信息；本地启动的会话没有这个字段（gRPC SessionResponse 按它的有无带 remote_* 字段） */
  remote?: SessionRemoteInfo;
}

/**
 * 远程浏览器会话的附加信息（PR-1：机器端经 CDP 连第三方云浏览器）。
 * 存在即表示该会话不是本机 launch 的浏览器：文件上传/下载、共享登录态等依赖本机磁盘的能力不可用。
 */
export interface SessionRemoteInfo {
  /** 提供这个远程会话的 provider（remote-browser 配置里的 name） */
  provider: string;
  /** provider 侧的会话 id（cloudflare 返回的 sessionId；static-ws 用本机会话 id 占位），用于 closeSession 兜底关闭 */
  providerSessionId?: string;
  /** provider 返回的 CDP WebSocket 上游地址（wss），代理透传的目标 */
  upstreamWs: string;
  /** 连接建立时刻（Unix 毫秒） */
  connectedAt: number;
  /**
   * 发出「创建远端会话」请求那一刻的墙钟（Unix 毫秒），早于 connectedAt（要加上网络往返和远端启动的耗时）。
   * 厂商按会话存活时间计费，管理端对账时以这个时刻为起点最接近账单
   */
  createRequestedAt: number;
}

export interface SessionInfo {
  /** 本机 CDP 端口；远程会话没有本机端点，不设置 */
  port?: number;
  browser: Browser;
  /** 本机 CDP 路径；远程会话没有本机端点，不设置 */
  path?: string;
  lastActivity: number;
  startTime: number;
  screenshotUrl?: string;
  fingerprint?: BrowserFingerprintWithHeaders;
  wsEndpoint: string;
  config: SessionConfig;
  userId?: number;
  sessionId?: string;
  sharedUserData?: boolean;
  userDataDir?: string;
  activePageId?: string;
  /** 远程浏览器会话的信息；本地启动的会话没有这个字段 */
  remote?: SessionRemoteInfo;
}

export interface BrowserTabInfo {
  id: string;
  url: string;
  title: string;
  active: boolean;
}

export interface ConnectionInfo {
  connectedAt: number;
  lastActivity: number;
  totalConnectedTime: number;
}
