import { randomUUID } from 'crypto';
import { Page, Browser } from 'puppeteer-core';
import { EventEmitter } from 'events';
import { logger } from '@shared/utils/logger.js';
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
  handleConnection as handleConnectionFn,
  updateActivity as updateActivityFn,
  handleDisconnection as handleDisconnectionFn,
  startActivityReporting as startActivityReportingFn,
  stopActivityReporting as stopActivityReportingFn,
} from './browser-connection.js';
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
  private activityReportInterval: NodeJS.Timeout | null = null;
  private userSharedBrowsers: Map<number, string> = new Map();
  private remoteCursorChallenges: Map<string, StoredRemoteCursorChallenge> = new Map();
  private remoteCursorCalibrationTimers: Map<string, NodeJS.Timeout> = new Map();
  private tabListChangedTimers: Map<string, NodeJS.Timeout> = new Map();

  private constructor() {
    super();
    this.activityReportInterval = startActivityReportingFn(this.getState(), (sessionId) =>
      this.handleDisconnection(sessionId)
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
      userSharedBrowsers: this.userSharedBrowsers,
      emit: this.emit.bind(this),
      takeScreenshot: (sessionId: string) => this.takeScreenshot(sessionId),
      closeBrowser: (sessionId: string) => this.closeBrowser(sessionId),
    };
  }

  // ===== Lifecycle =====

  async launchBrowser(sessionId: string, options: BrowserLaunchOptions = {}): Promise<BrowserInstance> {
    const instance = await launchBrowserFn(this.getState(), sessionId, options);
    this.registerTabTracking(sessionId);
    return instance;
  }

  async closeBrowser(sessionId: string): Promise<boolean> {
    return closeBrowserFn(this.getState(), sessionId);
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
      currentConfig.clip = newConfig.clip ?? undefined;
      changed = true;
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
