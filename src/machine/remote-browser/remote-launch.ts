import fs from 'fs/promises';
import os from 'os';
import puppeteerStealth from 'puppeteer-extra';
import { logger } from '@shared/utils/logger.js';
import type { BrowserInstance, BrowserLaunchOptions, SessionRemoteInfo } from '../types.js';
import { DEFAULT_SESSION_CONFIG } from '../browser-constants.js';
import { generateFingerprint, applyFingerprintToPage } from '../browser-utils.js';
import { handleTargetChangeHandler, attachPageInitHandlers } from '../browser-target-handlers.js';
import { scheduleConnectTimeout } from '../browser-connection.js';
import { resolvePathInsideRoots, storageStateFileSchema } from '../grpc/launch-request.schema.js';
import { CLIPBOARD_INTERCEPTOR_SCRIPT } from '../session_handlers/clipboard-constants.js';
import { ANTI_DETECTION_SCRIPT } from '../browser-script-constants.js';
import { injectFocusinScript, injectMouseTrackingScript } from '../session_handlers/page-inject.js';
import { observeRemoteDialog } from '../session_handlers/events-dialog.js';
import { observeRemoteFileChooser } from '../session_handlers/events-form.js';
import { CONFIG } from '../config.js';
import { startRemoteKeepalive, stopRemoteKeepalive } from './keepalive.js';
import { getRemoteBrowserRuntime } from './config.js';
import type { RemoteProviderSession, RemoteBrowserProvider } from './provider.js';
import type { RemoteBrowserRuntime } from './config.js';
import type { LifecycleState } from '../browser-lifecycle.js';

const puppeteer = puppeteerStealth.default;

/** 本地路径的启动超时是 120000，这里保持一致 */
const REMOTE_CONNECT_TIMEOUT_MS = 120_000;

/**
 * 远程浏览器启动路径（PR-1）：
 * 选 provider → REST 创建远程会话 → puppeteer.connect 上去 → 页面级设置（viewport / UA /
 * cookies / storageState 都是页面级 CDP，connect 之后照样能用）→ 注册 SessionInfo。
 *
 * 与本地路径刻意不同的点：
 * - 不调用 recordBrowserPid：远程会话没有本机浏览器进程；
 * - 不建 userDataDir、不走 ProxyChain：登录态和代理链都是本机概念；
 * - 不做 setupSessionDownloads：下载落在浏览器所在机器的磁盘上，本机管理不到；
 * - stealth 里依赖 launch（启动参数、二进制补丁）的部分在 connect 路径上不存在，
 *   反检测只有页面级的 ANTI_DETECTION_SCRIPT / 指纹注入，这是已知的弱化点；
 * - keepalive 定时器兜住云侧空闲回收，ping 失败按断线处理。
 */
export async function launchRemoteBrowser(
  state: LifecycleState,
  runtime: RemoteBrowserRuntime,
  sessionId: string,
  options: BrowserLaunchOptions
): Promise<BrowserInstance> {
  logger.info(`走远程浏览器分支启动 (sessionId: ${sessionId})`);
  const userId = options.userId;
  const sharedUserData = false; // 共享登录态在远程会话不可用（入口已拒绝，这里兜底）

  const provider = runtime.selectProvider();

  let created: RemoteProviderSession | undefined;
  let browser: import('puppeteer').Browser | undefined;
  // 厂商按会话存活时间计费：以「发出创建请求」的时刻为起点最接近账单，连接完成后再记就漏掉了启动耗时
  const createRequestedAt = Date.now();
  try {
    created = await provider.createSession({
      sessionId,
      viewport: options.viewport,
      userAgent: options.userAgent,
      headless: options.headless,
    });

    const connectPromise = puppeteer.connect({
      browserWSEndpoint: created.wsEndpoint,
      // cloudflare 的 wss 需要 Authorization: Bearer 头（puppeteer-core 24.x 的 ConnectOptions 支持 headers）
      headers: provider.connectionHeaders?.(),
      defaultViewport:
        options.defaultViewport ??
        (options.viewport
          ? { width: options.viewport.width || 1280, height: options.viewport.height || 800, deviceScaleFactor: 1 }
          : { width: 1280, height: 800, deviceScaleFactor: 1 }),
      protocolTimeout: 60_000,
    } as Parameters<typeof puppeteer.connect>[0]);
    const timeoutPromise = new Promise<never>((_, reject) => {
      const timer = setTimeout(() => {
        reject(new Error(`远程浏览器连接超时 (${REMOTE_CONNECT_TIMEOUT_MS}ms)`));
      }, REMOTE_CONNECT_TIMEOUT_MS);
      timer.unref();
    });
    browser = await Promise.race([connectPromise, timeoutPromise]);
  } catch (error: unknown) {
    // 兜底关闭：第三方按运行时长计费，创建成功但 connect 失败 / 超时的会话必须关掉，不能留孤儿烧钱
    if (created?.providerSessionId) {
      try {
        await provider.closeSession(created.providerSessionId);
        logger.warn(`远程会话启动失败，已兜底关闭远端会话 (sessionId: ${sessionId}, provider: ${provider.name})`);
      } catch (closeError: unknown) {
        logger.error(
          `远程会话启动失败，兜底关闭远端会话也失败（可能产生孤儿计费会话） (sessionId: ${sessionId}, provider: ${provider.name}):`,
          closeError
        );
      }
    }
    throw error;
  }
  if (!browser) {
    // try 成功则必已赋值，失败则已抛出；这里只是让类型收窄
    throw new Error('远程浏览器连接结果为空');
  }

  // ---- 页面级设置：与本地路径的 primaryPage 处理保持一致 ----
  const fingerprint = generateFingerprint(options);
  if (fingerprint && !options.userAgent) {
    options.userAgent = fingerprint.fingerprint.navigator.userAgent;
  } else if (fingerprint && options.userAgent) {
    fingerprint.fingerprint.navigator.userAgent = options.userAgent;
    if (fingerprint.headers?.['User-Agent']) {
      fingerprint.headers['User-Agent'] = options.userAgent;
    }
  }
  const initialConfig = {
    ...DEFAULT_SESSION_CONFIG,
    ...(options.sessionConfig || {}),
  };
  initialConfig.remoteCursorCalibrated = false;
  if (initialConfig.remoteCursor === true) {
    initialConfig.remoteCursor = false;
    logger.warn(`Initial remote cursor request rejected without calibration (sessionId: ${sessionId})`);
  }

  const primaryPage = (await browser.pages())[0];
  if (primaryPage) {
    if (options.userAgent) {
      // 本地路径用 --user-agent 启动参数，远程只能页面级设置
      try {
        await primaryPage.setUserAgent(options.userAgent);
      } catch (uaError: unknown) {
        logger.warn(`设置 UserAgent 失败 (sessionId: ${sessionId}):`, uaError);
      }
    }
    if (options.viewport) {
      try {
        await primaryPage.setViewport(options.viewport);
        logger.info(`Viewport 已设置: ${options.viewport.width}x${options.viewport.height}`);
      } catch (viewportError: unknown) {
        logger.warn('设置 Viewport 失败:', viewportError);
      }
    }
    if (options.timezone) {
      try {
        await primaryPage.emulateTimezone(options.timezone);
        logger.info(`时区已设置: ${options.timezone}`);
      } catch (timezoneError: unknown) {
        logger.warn('设置时区失败:', timezoneError);
      }
    }
  }

  if ((options.storageStatePath || options.storageState) && primaryPage) {
    try {
      let storageState = options.storageState;
      if (options.storageStatePath && !storageState) {
        // storageStatePath 指的是 machine 上的文件：只允许数据目录 / 系统临时目录，内容也要过 schema
        const storageStateFile = resolvePathInsideRoots(options.storageStatePath, [CONFIG.dataDir, os.tmpdir()]);
        if (!storageStateFile) {
          throw new Error(`storageStatePath 必须位于数据目录或系统临时目录内: ${options.storageStatePath}`);
        }
        const storageContent = await fs.readFile(storageStateFile, 'utf-8');
        storageState = storageStateFileSchema.parse(JSON.parse(storageContent));
      }
      if (storageState?.cookies?.length) {
        try {
          await primaryPage.setCookie(...storageState.cookies);
          logger.info(`Cookies 设置成功 (${storageState.cookies.length} 个)`);
        } catch (cookieError: unknown) {
          logger.warn('设置 Cookies 失败:', cookieError);
        }
      }
      if (storageState?.origins?.length) {
        for (const origin of storageState.origins) {
          try {
            await primaryPage.goto(origin.origin, { waitUntil: 'domcontentloaded', timeout: 10000 });
            await primaryPage.evaluate((items) => {
              items.forEach((item) => {
                localStorage.setItem(item.name, item.value);
              });
            }, origin.localStorage);
            logger.info(`localStorage 设置成功: ${origin.origin}`);
          } catch (originError: unknown) {
            logger.warn(`设置 localStorage 失败 (${origin.origin}):`, originError);
          }
        }
      }
    } catch (error: unknown) {
      logger.error('处理 storageState 时出错:', error);
    }
  }

  // ---- 浏览器级事件：断线按会话结束处理 + 兜底关远端 ----
  {
    const disconnectAction = () =>
      state
        .closeBrowser(sessionId)
        .catch((error: unknown) => logger.error(`关闭断开连接的浏览器时出错 (sessionId: ${sessionId}):`, error));
    browser.on('targetchanged', handleTargetChangeHandler(sessionId) as unknown as Parameters<typeof browser.on>[1]);
    browser.on('disconnected', () => {
      // 远程会话上我们的 CDP 连接掉了 ≠ 远端浏览器一定没了；PR-1 统一按会话结束处理，
      // 关闭路径会兜底调 provider.closeSession 防止孤儿计费（自动重连是后续项）
      logger.warn(
        `远程浏览器 CDP 连接已断开，按会话结束处理（远端浏览器可能仍在运行，将尝试关闭远端会话） (sessionId: ${sessionId})`
      );
      disconnectAction();
    });
    try {
      await attachPageInitHandlers(
        browser as unknown as Parameters<typeof attachPageInitHandlers>[0],
        sessionId,
        fingerprint,
        {
          timezone: options.timezone,
          shouldInjectRemoteCursor: () => {
            const config = state.sessions.get(sessionId)?.config;
            return config?.remoteCursor === true || config?.remoteCursorPreview === true;
          },
        }
      );
    } catch (preinjectError: unknown) {
      logger.warn(
        `Failed to attach new-tab init handlers (non-fatal, new tabs only get the launch-level fingerprint) (sessionId: ${sessionId}):`,
        preinjectError
      );
    }
  }

  // ---- 主页面辅助脚本：与本地路径一致（dialog / filechooser / focusin / 剪贴板 / 反检测 / 指纹） ----
  if (primaryPage) {
    try {
      primaryPage.on('dialog', (dialog) => observeRemoteDialog(sessionId, dialog));
      void observeRemoteFileChooser(sessionId, primaryPage as unknown as import('puppeteer-core').Page).catch(
        (fileChooserError: unknown) => {
          logger.warn(`Failed to observe remote file chooser for session ${sessionId}:`, fileChooserError);
        }
      );
      await injectFocusinScript(sessionId, primaryPage as unknown as import('puppeteer-core').Page);
      await injectMouseTrackingScript(
        primaryPage as unknown as import('puppeteer-core').Page,
        initialConfig.remoteCursorPreview === true
      );
    } catch (focusErr: unknown) {
      logger.warn(`Failed to inject focusin on primaryPage for session ${sessionId}:`, focusErr);
    }
    try {
      await primaryPage.evaluateOnNewDocument(CLIPBOARD_INTERCEPTOR_SCRIPT);
      await primaryPage.evaluate(CLIPBOARD_INTERCEPTOR_SCRIPT);
    } catch (primaryClipErr: unknown) {
      logger.warn(`Failed to inject clipboard on primary page (session: ${sessionId}):`, primaryClipErr);
    }
    await primaryPage
      .evaluateOnNewDocument(() => {
        document.addEventListener(
          'click',
          (e) => {
            const target = e.target as HTMLElement;
            if (target.tagName === 'INPUT' && (target as HTMLInputElement).type === 'file') {
              e.preventDefault();
              e.stopPropagation();
              window.__fileInputClickEvent = {
                timestamp: Date.now(),
                accept: (target as HTMLInputElement).accept || null,
                multiple: (target as HTMLInputElement).multiple || false,
              };
            }
          },
          true
        );
      })
      .catch((e: unknown) => {
        logger.debug('Error injecting file input interceptor:', (e as Error)?.message);
      });
    try {
      await primaryPage.evaluateOnNewDocument(ANTI_DETECTION_SCRIPT);
      await primaryPage.evaluate(ANTI_DETECTION_SCRIPT);
      logger.info(`Anti-detection injects applied on primaryPage for session ${sessionId}`);
    } catch (antiDetectErr: unknown) {
      logger.warn(`Failed to apply anti-detection on primaryPage (session: ${sessionId}):`, antiDetectErr);
    }
    if (fingerprint) {
      try {
        await applyFingerprintToPage(primaryPage as unknown as import('puppeteer').Page, fingerprint);
        logger.info(`Fingerprint injected on primaryPage for session ${sessionId}`);
      } catch (fpErr: unknown) {
        logger.warn(`Failed to inject fingerprint on primaryPage (session: ${sessionId}):`, fpErr);
      }
    }
  }

  const now = Date.now();
  const primaryPageTarget = primaryPage?.target() as unknown as { _targetId?: string } | undefined;
  const remote: SessionRemoteInfo = {
    provider: provider.name,
    providerSessionId: created.providerSessionId,
    upstreamWs: created.wsEndpoint,
    connectedAt: now,
    createRequestedAt,
  };
  state.sessions.set(sessionId, {
    // 远程会话没有本机 CDP 端口 / 路径：port、path 不设（CDP 代理按 remote 分支透传）
    browser: browser as unknown as import('puppeteer-core').Browser,
    lastActivity: now,
    startTime: now,
    wsEndpoint: created.wsEndpoint,
    config: initialConfig,
    fingerprint: fingerprint ?? undefined,
    userId,
    sessionId,
    sharedUserData,
    activePageId: primaryPageTarget?._targetId,
    remote,
  });

  // 会话已注册：等待客户端接入的超时与本地路径一致
  scheduleConnectTimeout(state, sessionId, state.closeBrowser);

  // 保活：兜住云侧空闲回收；ping 失败按断线处理（关闭会话 + 兜底关远端）
  startRemoteKeepalive(sessionId, browser as unknown as { target(): { createCDPSession(): Promise<unknown> } }, {
    intervalMs: CONFIG.remoteKeepalivePingMs,
    onDown: (downSessionId) => {
      void state.closeBrowser(downSessionId).catch((error: unknown) => {
        logger.error(`远程会话保活失败后的关闭出错 (sessionId: ${downSessionId}):`, error);
      });
    },
  });

  logger.info(
    `远程浏览器已就绪 (sessionId: ${sessionId}, provider: ${provider.name}, providerSessionId: ${created.providerSessionId ?? '-'})`
  );

  const screenshotUrl = await state.takeScreenshot(sessionId);
  // remote 带出远端信息：gRPC SessionResponse 用它回 remote_provider / remote_session_id / remote_started_at_ms
  return { browserWSEndpoint: created.wsEndpoint, port: 0, path: '', screenshotUrl, remote };
}

/**
 * 关闭远程会话的远端资源：停保活定时器 + 调 provider.closeSession 防孤儿计费。
 * 对 connect 的浏览器，之后 browser.close() 会终止远端浏览器（这是我们要的）。
 * 任何一步失败都由调用方记日志，不能让一条失败挡住另一条。
 */
export async function closeRemoteSessionResources(sessionId: string, remote: SessionRemoteInfo): Promise<void> {
  stopRemoteKeepalive(sessionId);
  if (!remote.providerSessionId) {
    // static-ws 之外的 provider 一定有 providerSessionId；没有就没有远端会话可关
    return;
  }
  const provider: RemoteBrowserProvider | undefined = getRemoteBrowserRuntime()?.findProvider(remote.provider);
  if (!provider) {
    logger.warn(
      `关闭远程会话时找不到 provider（配置可能已变化），远端会话可能成为孤儿计费会话 (sessionId: ${sessionId}, provider: ${remote.provider})`
    );
    return;
  }
  await provider.closeSession(remote.providerSessionId);
}
