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
  port: number;
  path: string;
  screenshotUrl?: string;
}

export interface SessionInfo {
  port: number;
  browser: Browser;
  path: string;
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
