import { Page, Browser } from 'puppeteer-core';
import { EventEmitter } from 'events';
import { logger } from '@shared/utils/logger.js';
import { formatZodIssues } from '@shared/utils/validation.js';
import { CONFIG } from './config.js';
import { clipShapeSchema } from './schemas/ws-events.schema.js';
import type { SessionConfig, BrowserLaunchOptions, BrowserInstance, SessionInfo } from './types.js';
import { takeScreenshot as takeScreenshotFn } from './session_handlers/screenshot.js';
import {
  updateSessionActivity as updateSessionActivityFn,
  listSessionLastActivity as listSessionLastActivityFn,
  handleConnection as handleConnectionFn,
  updateActivity as updateActivityFn,
  handleDisconnection as handleDisconnectionFn,
  startActivityReporting as startActivityReportingFn,
  stopActivityReporting as stopActivityReportingFn,
  reclaimIdleSessions as reclaimIdleSessionsFn,
  listIdleSessions as listIdleSessionsFn,
} from './browser-connection.js';
import type { ReclaimIdleResult } from './browser-connection.js';
import type { SessionCloseReason } from '@shared/types/grpc.js';
import {
  launchBrowser as launchBrowserFn,
  closeBrowser as closeBrowserFn,
  closeAllBrowsers as closeAllBrowsersFn,
} from './browser-lifecycle.js';
import type { LifecycleState } from './browser-lifecycle.js';

export type { SessionConfig, BrowserOptions, BrowserLaunchOptions, BrowserInstance } from './types.js';

export class BrowserService extends EventEmitter {
  private static instance: BrowserService | null = null;
  private sessions: Map<string, SessionInfo> = new Map();
  private connections: Map<string, import('./types.js').ConnectionInfo> = new Map();
  private disconnectionTimers: Map<string, NodeJS.Timeout> = new Map();
  private connectTimers: Map<string, NodeJS.Timeout> = new Map();
  private activityReportInterval: NodeJS.Timeout | null = null;
  private userSharedBrowsers: Map<number, string> = new Map();
  private closingSessions: Map<string, Promise<boolean>> = new Map();

  private constructor() {
    super();
    this.activityReportInterval = startActivityReportingFn(this.getState(), (sessionId, reason) =>
      this.closeBrowser(sessionId, reason)
    );
  }

  static getInstance(): BrowserService {
    if (!BrowserService.instance) {
      BrowserService.instance = new BrowserService();
    }
    return BrowserService.instance;
  }

  private getState(): LifecycleState {
    return {
      sessions: this.sessions,
      connections: this.connections,
      disconnectionTimers: this.disconnectionTimers,
      connectTimers: this.connectTimers,
      userSharedBrowsers: this.userSharedBrowsers,
      closingSessions: this.closingSessions,
      emit: this.emit.bind(this),
      takeScreenshot: (sessionId: string) => this.takeScreenshot(sessionId),
      closeBrowser: (sessionId: string, reason?: SessionCloseReason) => this.closeBrowser(sessionId, reason),
    };
  }

  // ===== Lifecycle =====

  async launchBrowser(sessionId: string, options: BrowserLaunchOptions = {}): Promise<BrowserInstance> {
    return launchBrowserFn(this.getState(), sessionId, options);
  }

  async closeBrowser(sessionId: string, reason?: SessionCloseReason): Promise<boolean> {
    return closeBrowserFn(this.getState(), sessionId, reason);
  }

  async closeAllBrowsers(): Promise<void> {
    return closeAllBrowsersFn(
      this.getState(),
      (sid) => this.closeBrowser(sid),
      () => this.stopActivityReporting()
    );
  }

  // ===== Connection =====

  updateSessionActivity(sessionId: string) {
    updateSessionActivityFn(this.getState(), sessionId);
  }

  handleConnection(sessionId: string): void {
    handleConnectionFn(this.getState(), sessionId);
  }

  updateActivity(sessionId: string): void {
    updateActivityFn(this.getState(), sessionId);
  }

  handleDisconnection(sessionId: string): void {
    handleDisconnectionFn(this.getState(), sessionId, (sid) => this.closeBrowser(sid));
  }

  // ===== 空闲回收 =====

  /** 当前已连接会话的空闲情况（心跳、日志、调试用） */
  listIdleSessions() {
    return listIdleSessionsFn(this.getState());
  }

  /**
   * 资源紧张时提前回收空闲会话（#100，管理端通过 gRPC ReclaimIdleSessions 发起）。
   * 管理端传来的阈值只能比本机下限 SESSION_IDLE_RECLAIM_MIN_MS 长：
   * gRPC 端口没配密钥时没有鉴权，这个下限保证刚停顿几秒的会话不会被回收。
   */
  async reclaimIdleSessions(options: {
    minIdleMs: number;
    maxCount: number;
  }): Promise<ReclaimIdleResult & { effectiveMinIdleMs: number; disabled: boolean }> {
    const disabled = !(CONFIG.sessionActivityTimeout > 0);
    const effectiveMinIdleMs = Math.max(options.minIdleMs, CONFIG.sessionIdleReclaimMinMs);
    if (disabled) {
      return { reclaimed: [], skipped: 0, effectiveMinIdleMs, disabled: true };
    }
    if (options.minIdleMs < CONFIG.sessionIdleReclaimMinMs) {
      logger.info(
        `提前回收：请求的空闲阈值 ${options.minIdleMs}ms 低于本机下限 ${CONFIG.sessionIdleReclaimMinMs}ms (SESSION_IDLE_RECLAIM_MIN_MS)，按下限执行`
      );
    }
    const { reclaimed, skipped } = await reclaimIdleSessionsFn(
      this.getState(),
      { minIdleMs: effectiveMinIdleMs, maxCount: options.maxCount },
      (sessionId, reason) => this.closeBrowser(sessionId, reason)
    );
    return { reclaimed, skipped, effectiveMinIdleMs, disabled: false };
  }

  stopActivityReporting() {
    this.activityReportInterval = stopActivityReportingFn(this.activityReportInterval);
  }

  // ===== Screenshot =====

  async takeScreenshot(sessionId: string): Promise<string | undefined> {
    return takeScreenshotFn(this, sessionId, (screenshotUrl) => {
      const session = this.sessions.get(sessionId);
      if (session) {
        session.screenshotUrl = screenshotUrl;
      }
    });
  }

  // ===== Session Query =====

  getPort(sessionId: string): number | null {
    return this.sessions.get(sessionId)?.port ?? null;
  }

  getPath(sessionId: string): string | null {
    return this.sessions.get(sessionId)?.path ?? null;
  }

  getActiveSessions(): number {
    return this.sessions.size;
  }

  /**
   * 获取所有活跃 session 的 userDataDir 路径集合
   * 用于孤儿 user-data 清理时跳过正在运行的会话
   */
  getActiveUserDataDirs(): Set<string> {
    const dirs = new Set<string>();
    for (const session of this.sessions.values()) {
      if (session.userDataDir) {
        dirs.add(session.userDataDir);
      }
    }
    return dirs;
  }

  getBrowserWSEndpoint(sessionId: string): string | null {
    return this.sessions.get(sessionId)?.wsEndpoint ?? null;
  }

  async getSessionPage(sessionId: string): Promise<Page | null> {
    const session = this.sessions.get(sessionId);
    if (!session?.browser || !session.browser.isConnected()) {
      logger.warn(`获取页面：会话或浏览器无效 (sessionId: ${sessionId})`);
      if (session) await this.closeBrowser(sessionId);
      return null;
    }
    try {
      const pages = await session.browser.pages();
      const mainPage = pages.find(
        (p) =>
          !p.isClosed() &&
          !p.url().startsWith('about:blank') &&
          !p.url().startsWith('devtools://') &&
          !p.url().startsWith('chrome-error://') &&
          !p.url().startsWith('chrome://') &&
          !p.url().startsWith('file://')
      );
      if (!mainPage && pages.length > 0) {
        return pages.find((p) => !p.isClosed()) || null;
      }
      return mainPage || null;
    } catch (error: unknown) {
      logger.error(`获取页面失败 (sessionId: ${sessionId}):`, error);
      await this.closeBrowser(sessionId);
      return null;
    }
  }

  getSessionConfig(sessionId: string): SessionConfig | null {
    const session = this.sessions.get(sessionId);
    return session ? { ...session.config } : null;
  }

  updateSessionConfig(sessionId: string, newConfig: Partial<SessionConfig>): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) {
      logger.warn(`更新配置：会话不存在 (sessionId: ${sessionId})`);
      return false;
    }
    const currentConfig = session.config;
    let changed = false;
    if (newConfig.fps !== undefined && currentConfig.fps !== newConfig.fps) {
      currentConfig.fps = newConfig.fps;
      changed = true;
    }
    if (newConfig.clip !== undefined && JSON.stringify(currentConfig.clip) !== JSON.stringify(newConfig.clip)) {
      // clip 会被加到每次鼠标坐标上（getTransformedCoordinates），NaN / 负数 / 超大值都会把点击打到页面外
      const clipResult = clipShapeSchema.safeParse(newConfig.clip);
      if (clipResult.success) {
        currentConfig.clip = clipResult.data;
        changed = true;
      } else {
        logger.warn(`忽略非法的 clip 配置 (sessionId: ${sessionId}): ${formatZodIssues(clipResult.error)}`);
      }
    }
    if (newConfig.interactionMode !== undefined && currentConfig.interactionMode !== newConfig.interactionMode) {
      currentConfig.interactionMode = newConfig.interactionMode;
      if (newConfig.touchMode === undefined) {
        currentConfig.touchMode =
          currentConfig.interactionMode === 'captcha_slider' || currentConfig.interactionMode === 'touch'
            ? 'touch'
            : 'touchpad';
        logger.debug(`Implicitly updated touchMode to ${currentConfig.touchMode}`);
      }
      changed = true;
    }
    if (newConfig.touchMode !== undefined && currentConfig.touchMode !== newConfig.touchMode) {
      currentConfig.touchMode = newConfig.touchMode;
      changed = true;
    }
    if (changed) {
      this.updateSessionActivity(sessionId);
      logger.info(`会话配置已更新 (sessionId: ${sessionId}): ${JSON.stringify(currentConfig)}`);
      this.emit('configUpdated', sessionId, { ...currentConfig });
      return true;
    } else {
      logger.debug(`未检测到实际配置更改 (sessionId: ${sessionId})`);
      return false;
    }
  }

  getSessionBrowser(sessionId: string): Browser | undefined {
    return this.sessions.get(sessionId)?.browser;
  }

  getTransformedCoordinates(sessionId: string, x: number, y: number): { tx: number; ty: number } | null {
    const config = this.getSessionConfig(sessionId);
    if (!config) return null;
    if (config.clip) {
      return { tx: config.clip.x + x, ty: config.clip.y + y };
    }
    return { tx: x, ty: y };
  }

  // ===== Session Manager Public API =====

  getSession(sessionId: string): SessionInfo | undefined {
    return this.sessions.get(sessionId);
  }

  setSession(sessionId: string, ctx: SessionInfo): void {
    this.sessions.set(sessionId, ctx);
  }

  deleteSession(sessionId: string): boolean {
    return this.sessions.delete(sessionId);
  }

  hasSession(sessionId: string): boolean {
    return this.sessions.has(sessionId);
  }

  sessionCount(): number {
    return this.sessions.size;
  }

  sessionKeys(): string[] {
    return Array.from(this.sessions.keys());
  }

  /** 与 sessionKeys() 同序同长的会话最后活动时间（Unix 毫秒），心跳带个管理端落库用；没有客户端接入过的会话为 0 */
  sessionLastActivity(): number[] {
    return listSessionLastActivityFn(this.getState());
  }

  sessionValues(): SessionInfo[] {
    return Array.from(this.sessions.values());
  }

  forEachSession(callback: (ctx: SessionInfo, id: string) => void): void {
    this.sessions.forEach((ctx, id) => callback(ctx, id));
  }

  getSessionStartTime(sessionId: string): number | undefined {
    return this.sessions.get(sessionId)?.startTime;
  }
}

export const browserService = BrowserService.getInstance();
export const sessionManager = browserService;

export default browserService;
