import { randomUUID } from 'crypto';
import { Page, Browser } from 'puppeteer-core';
import { EventEmitter } from 'events';
import { logger } from '@shared/utils/logger.js';
import { formatZodIssues } from '@shared/utils/validation.js';
import { CONFIG } from './config.js';
import { clipShapeSchema } from './schemas/ws-events.schema.js';
import type {
  BrowserTabInfo,
  RemoteCursorCalibrationChallenge,
  RemoteCursorCalibrationResult,
  SessionConfig,
  BrowserLaunchOptions,
  BrowserInstance,
  SessionInfo,
} from './types.js';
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

type StoredRemoteCursorChallenge = RemoteCursorCalibrationChallenge & {
  points: Array<{ x: number; y: number }>;
};

type PageTargetId = string;

function getPageTargetId(page: Page): PageTargetId {
  const target = page.target() as unknown as { _targetId?: PageTargetId };
  if (!target._targetId) throw new Error('Page target has no CDP targetId');
  return target._targetId;
}

export class BrowserService extends EventEmitter {
  private static instance: BrowserService | null = null;
  private sessions: Map<string, SessionInfo> = new Map();
  private connections: Map<string, import('./types.js').ConnectionInfo> = new Map();
  private disconnectionTimers: Map<string, NodeJS.Timeout> = new Map();
  private connectTimers: Map<string, NodeJS.Timeout> = new Map();
  private activityReportInterval: NodeJS.Timeout | null = null;
  private userSharedBrowsers: Map<number, string> = new Map();
  private closingSessions: Map<string, Promise<boolean>> = new Map();
  private remoteCursorChallenges: Map<string, StoredRemoteCursorChallenge> = new Map();
  private remoteCursorCalibrationTimers: Map<string, NodeJS.Timeout> = new Map();
  private tabListChangedTimers: Map<string, NodeJS.Timeout> = new Map();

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
    const instance = await launchBrowserFn(this.getState(), sessionId, options);
    this.registerTabTracking(sessionId);
    return instance;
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

  /**
   * 会话是不是云端会话：会话记录上的 remote（SessionRemoteInfo）有值 = 经 CDP 连第三方云浏览器。
   * 截图（WebP）、实时画面（起点码率）按它走云端链路的低带宽适配
   */
  isRemoteSession(sessionId: string): boolean {
    return this.sessions.get(sessionId)?.remote !== undefined;
  }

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
      const activePage = session.activePageId
        ? pages.find((page) => !page.isClosed() && getPageTargetId(page) === session.activePageId)
        : undefined;
      if (activePage) return activePage;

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

  async listBrowserTabs(sessionId: string): Promise<BrowserTabInfo[]> {
    const session = this.sessions.get(sessionId);
    if (!session?.browser.isConnected()) return [];

    const pages = await session.browser.pages();
    const activePage = await this.getSessionPage(sessionId);
    const activePageId = activePage ? getPageTargetId(activePage) : undefined;
    return Promise.all(
      pages
        .filter((page) => !page.isClosed() && !page.url().startsWith('devtools://'))
        .map(async (page) => {
          const pageId = getPageTargetId(page);
          return {
            id: pageId,
            url: page.url(),
            title: await page.title().catch(() => ''),
            active: activePageId === pageId,
          };
        })
    );
  }

  async setActivePage(sessionId: string, page: Page): Promise<boolean> {
    const session = this.sessions.get(sessionId);
    if (!session || page.isClosed()) return false;

    session.activePageId = getPageTargetId(page);
    this.emit('tabSwitched', sessionId, page);
    this.emit('tabListChanged', sessionId);
    return true;
  }

  private registerTabTracking(sessionId: string): void {
    const session = this.sessions.get(sessionId);
    if (!session) return;

    session.browser.on('targetcreated', (target: import('puppeteer-core').Target) => {
      void (async () => {
        if (target.type() !== 'page') return;
        const page = await target.page();
        if (!page || page.isClosed() || page.url().startsWith('devtools://')) return;

        await this.setActivePage(sessionId, page);
        this.emit('tabCreated', sessionId, page);
      })().catch((error: unknown) => {
        logger.warn(`处理新标签页失败 (sessionId: ${sessionId}):`, error);
      });
    });

    session.browser.on('targetchanged', (target: import('puppeteer-core').Target) => {
      if (target.type() !== 'page' || this.tabListChangedTimers.has(sessionId)) return;
      this.tabListChangedTimers.set(
        sessionId,
        setTimeout(() => {
          this.tabListChangedTimers.delete(sessionId);
          if (this.sessions.has(sessionId)) this.emit('tabListChanged', sessionId);
        }, 120).unref()
      );
    });

    session.browser.on('targetdestroyed', (target: import('puppeteer-core').Target) => {
      void (async () => {
        if (target.type() !== 'page') return;
        const destroyedPageId = (target as unknown as { _targetId?: PageTargetId })._targetId;
        if (destroyedPageId && this.sessions.get(sessionId)?.activePageId !== destroyedPageId) {
          this.emit('tabListChanged', sessionId);
          return;
        }

        const pages = await session.browser.pages().catch(() => []);
        const nextPage = pages.find((page) => !page.isClosed() && !page.url().startsWith('devtools://'));
        if (nextPage) await this.setActivePage(sessionId, nextPage);
        else this.emit('tabListChanged', sessionId);
      })().catch((error: unknown) => {
        logger.warn(`处理标签页关闭失败 (sessionId: ${sessionId}):`, error);
      });
    });
  }

  getSessionConfig(sessionId: string): SessionConfig | null {
    const session = this.sessions.get(sessionId);
    return session ? { ...session.config } : null;
  }

  updateSessionConfig(
    sessionId: string,
    newConfig: Partial<SessionConfig>,
    source: 'client' | 'server' = 'client'
  ): boolean {
    const session = this.sessions.get(sessionId);
    if (!session) {
      logger.warn(`更新配置：会话不存在 (sessionId: ${sessionId})`);
      return false;
    }
    const currentConfig = session.config;
    let changed = false;
    if (newConfig.remoteCursor === false) {
      newConfig.remoteCursorCalibrated = false;
    }
    if (source === 'client' && newConfig.remoteCursor === true && !currentConfig.remoteCursorCalibrated) {
      logger.warn(`拒绝开启远端光标：未通过校准 (sessionId: ${sessionId})`);
      return false;
    }

    if (source === 'client') delete newConfig.remoteCursorCalibrated;

    if (newConfig.fps !== undefined && currentConfig.fps !== newConfig.fps) {
      currentConfig.fps = newConfig.fps;
      changed = true;
    }
    if (
      newConfig.clip !== undefined &&
      JSON.stringify(currentConfig.clip ?? null) !== JSON.stringify(newConfig.clip ?? null)
    ) {
      // clip 会被加到每次鼠标坐标上（getTransformedCoordinates），NaN / 负数 / 超大值都会把点击打到页面外。
      // viewer 传 null 表示"取消裁剪"，其它值必须四个字段齐全且合法，否则忽略
      const nextClip = newConfig.clip ?? null;
      const clipResult = nextClip === null ? null : clipShapeSchema.safeParse(nextClip);
      if (clipResult === null) {
        currentConfig.clip = undefined;
        changed = true;
      } else if (clipResult.success) {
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
    if (newConfig.remoteCursor !== undefined && currentConfig.remoteCursor !== newConfig.remoteCursor) {
      currentConfig.remoteCursor = newConfig.remoteCursor;
      changed = true;
    }
    if (
      newConfig.remoteCursorPreview !== undefined &&
      currentConfig.remoteCursorPreview !== newConfig.remoteCursorPreview
    ) {
      currentConfig.remoteCursorPreview = newConfig.remoteCursorPreview;
      changed = true;
    }
    if (
      newConfig.remoteCursorCalibrated !== undefined &&
      currentConfig.remoteCursorCalibrated !== newConfig.remoteCursorCalibrated
    ) {
      currentConfig.remoteCursorCalibrated = newConfig.remoteCursorCalibrated;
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

  async startRemoteCursorCalibration(sessionId: string, page: Page): Promise<RemoteCursorCalibrationChallenge | null> {
    const session = this.sessions.get(sessionId);
    if (!session) return null;

    try {
      const viewport = page.viewport() ?? { width: 1280, height: 800 };
      const margin = 64;
      const points = Array.from({ length: 3 }, () => ({
        x: Math.round(margin + Math.random() * Math.max(1, viewport.width - margin * 2)),
        y: Math.round(margin + Math.random() * Math.max(1, viewport.height - margin * 2)),
      }));
      const nonce = randomUUID();
      const expiresAt = Date.now() + 10_000;
      const challenge: RemoteCursorCalibrationChallenge = {
        nonce,
        ...points[0],
        index: 0,
        total: points.length,
        expiresAt,
      };

      this.clearRemoteCursorCalibration(sessionId);
      this.remoteCursorChallenges.set(sessionId, { ...challenge, points });
      this.remoteCursorCalibrationTimers.set(
        sessionId,
        setTimeout(() => {
          void this.cancelRemoteCursorCalibration(sessionId, 'expired');
        }, 10_000).unref()
      );

      const updated = this.updateSessionConfig(
        sessionId,
        { remoteCursor: false, remoteCursorPreview: true, remoteCursorCalibrated: false },
        'server'
      );
      if (!updated) {
        this.clearRemoteCursorCalibration(sessionId);
        return null;
      }

      await page.evaluate((calibrationNonce: string) => {
        const remoteWindow = window as unknown as { __remoteCursorCalibrationNonce?: string };
        remoteWindow.__remoteCursorCalibrationNonce = calibrationNonce;
        document.getElementById('remote-cursor-pointer')?.style.setProperty('display', 'none');
      }, nonce);

      return challenge;
    } catch (error: unknown) {
      logger.warn(`启动远端光标校准失败 (sessionId: ${sessionId}):`, error);
      this.clearRemoteCursorCalibration(sessionId);
      return null;
    }
  }

  async verifyRemoteCursorCalibration(sessionId: string, page: Page): Promise<RemoteCursorCalibrationResult> {
    const stored = this.remoteCursorChallenges.get(sessionId);
    if (!stored) return { status: 'failed', reason: 'cancelled' };
    if (Date.now() >= stored.expiresAt) {
      await this.cancelRemoteCursorCalibration(sessionId, 'expired');
      return { status: 'failed', reason: 'expired' };
    }

    try {
      const cursor = await page.evaluate((_nonce: string) => {
        const remoteWindow = window as unknown as { __remoteCursorCalibrationNonce?: string };
        const element = document.getElementById('remote-cursor-pointer');
        return {
          nonce: remoteWindow.__remoteCursorCalibrationNonce,
          visible: Boolean(element && getComputedStyle(element).display !== 'none'),
          x: element ? Number.parseFloat(element.style.left || '') : Number.NaN,
          y: element ? Number.parseFloat(element.style.top || '') : Number.NaN,
        };
      }, stored.nonce);

      const nonceMatches = cursor.nonce === stored.nonce;
      const distance = Math.hypot(cursor.x - stored.x, cursor.y - stored.y);
      if (!nonceMatches || !cursor.visible || !Number.isFinite(distance) || distance > 8) {
        return { status: 'pending', challenge: { ...stored } };
      }

      const nextIndex = stored.index + 1;
      if (nextIndex < stored.total) {
        const nextPoint = stored.points[nextIndex];
        const nextChallenge: RemoteCursorCalibrationChallenge = {
          nonce: stored.nonce,
          ...nextPoint,
          index: nextIndex,
          total: stored.total,
          expiresAt: stored.expiresAt,
        };
        this.remoteCursorChallenges.set(sessionId, { ...nextChallenge, points: stored.points });
        return { status: 'next', challenge: nextChallenge };
      }

      this.clearRemoteCursorCalibration(sessionId);
      this.updateSessionConfig(
        sessionId,
        { remoteCursor: true, remoteCursorPreview: false, remoteCursorCalibrated: true },
        'server'
      );
      return { status: 'completed' };
    } catch (error: unknown) {
      logger.warn(`远端光标校准读取失败 (sessionId: ${sessionId}):`, error);
      await this.cancelRemoteCursorCalibration(sessionId, 'page_error');
      return { status: 'failed', reason: 'page_error' };
    }
  }

  async cancelRemoteCursorCalibration(
    sessionId: string,
    reason: 'expired' | 'page_error' | 'cancelled' = 'cancelled'
  ): Promise<boolean> {
    const existed = this.clearRemoteCursorCalibration(sessionId);
    const config = this.getSessionConfig(sessionId);
    if (config && (config.remoteCursorPreview || config.remoteCursor)) {
      this.updateSessionConfig(
        sessionId,
        { remoteCursor: false, remoteCursorPreview: false, remoteCursorCalibrated: false },
        'server'
      );
    }
    if (existed) {
      this.emit('cursorCalibrationFailed', sessionId, { reason });
    }
    return existed;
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
    this.clearRemoteCursorCalibration(sessionId);
    const tabTimer = this.tabListChangedTimers.get(sessionId);
    if (tabTimer) {
      clearTimeout(tabTimer);
      this.tabListChangedTimers.delete(sessionId);
    }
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

  private clearRemoteCursorCalibration(sessionId: string): boolean {
    const existed = this.remoteCursorChallenges.delete(sessionId);
    const timer = this.remoteCursorCalibrationTimers.get(sessionId);
    if (timer) {
      clearTimeout(timer);
      this.remoteCursorCalibrationTimers.delete(sessionId);
    }
    return existed;
  }
}

export const browserService = BrowserService.getInstance();
export const sessionManager = browserService;

export default browserService;
