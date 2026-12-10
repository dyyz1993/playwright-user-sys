import { Browser } from 'puppeteer-core';
import fsSync from 'fs';
import fs from 'fs/promises';
import os from 'os';
import ProxyChain from 'proxy-chain';
import puppeteerStealth from 'puppeteer-extra';
import { logger } from '@shared/utils/logger.js';
import type { BrowserLaunchOptions, BrowserInstance } from './types.js';
import { DEFAULT_SESSION_CONFIG } from './browser-constants.js';
import { calculateUserDataDir, ensureUserDataDir, generateFingerprint, getUserDataRoot } from './browser-utils.js';
import {
  attachPageInitHandlers,
  handleTargetChangeHandler,
  createDisconnectHandler,
} from './browser-target-handlers.js';
import {
  scheduleConnectTimeout,
  clearConnectTimer,
  setReclaimReason,
  clearReclaimReason,
} from './browser-connection.js';
import type { ConnectionState } from './browser-connection.js';
import { convertPuppeteerOptions as convertPuppeteerOptionsFn } from './session_handlers/puppeteer-config.js';
import { CLIPBOARD_INTERCEPTOR_SCRIPT } from './session_handlers/clipboard-constants.js';
import { ANTI_DETECTION_SCRIPT } from './browser-script-constants.js';
import { injectFocusinScript, injectMouseTrackingScript } from './session_handlers/page-inject.js';
import { observeRemoteDialog } from './session_handlers/events-dialog.js';
import { observeRemoteFileChooser } from './session_handlers/events-form.js';
import { removeSessionDownloads, setupSessionDownloads } from './session_handlers/events-downloads.js';
import { applyFingerprintToPage } from './browser-utils.js';
import { CONFIG } from './config.js';
import { resolvePathInsideRoots, storageStateFileSchema } from './grpc/launch-request.schema.js';
import { isBrowserArgAllowed, rejectDisallowedBrowserArgs } from '@shared/validation/browser-args.js';
import { recordBrowserPid, removeBrowserPid } from './browser-pid-registry.js';
import { getRemoteBrowserRuntime } from './remote-browser/config.js';
import { launchRemoteBrowser, closeRemoteSessionResources } from './remote-browser/remote-launch.js';
import type { SessionCloseReason } from '@shared/types/grpc.js';

const puppeteer = puppeteerStealth.default;

export interface LifecycleState extends ConnectionState {
  userSharedBrowsers: Map<number, string>;
  /** 正在关闭中的会话（会话 ID → 在途的关闭 Promise），保证并发 / 重复的关闭只真正执行一次 */
  closingSessions: Map<string, Promise<boolean>>;
  takeScreenshot(sessionId: string): Promise<string | undefined>;
  closeBrowser(sessionId: string, reason?: SessionCloseReason): Promise<boolean>;
}

export async function launchBrowser(
  state: LifecycleState,
  sessionId: string,
  options: BrowserLaunchOptions = {}
): Promise<BrowserInstance> {
  try {
    if (state.sessions.size >= CONFIG.maxSessions) {
      const error = new Error(`已达到最大并发会话数上限 (${CONFIG.maxSessions})，请稍后再试`) as Error & {
        code?: string;
      };
      (error as unknown as Record<string, unknown>).code = 'MAX_SESSIONS_REACHED';
      throw error;
    }

    // 远程浏览器后端（PR-1）：配置了 REMOTE_BROWSERS_CONFIG 且加载成功才走远程分支；
    // 未配置 = getRemoteBrowserRuntime() 为 null = 功能完全关闭，与原有本地路径逐字节一致。
    // 按会话代理 / 共享登录态依赖本机基础设施（本机代理链、本机磁盘上的 profile），
    // 远程会话给不了，宁可显式失败也不静默降级。
    const remoteRuntime = getRemoteBrowserRuntime();
    if (remoteRuntime) {
      if (options.proxy) {
        throw new Error('远程会话暂不支持按会话代理：代理链是机器端本机的基础设施，云端浏览器无法使用');
      }
      if (options.sharedUserData) {
        throw new Error('共享登录态在远程会话不可用：登录态 profile 存在机器端本机磁盘上');
      }
      return await launchRemoteBrowser(state, remoteRuntime, sessionId, options);
    }

    logger.info(`开始启动浏览器 (sessionId: ${sessionId})`);
    const timeout = 120000;
    const userId = options.userId;
    const sharedUserData = options.sharedUserData || false;

    if (sharedUserData && userId) {
      const existingSessionId = state.userSharedBrowsers.get(userId);
      if (existingSessionId) {
        const existingSession = state.sessions.get(existingSessionId);
        if (existingSession) {
          const error = new Error(
            `您已有一个活跃的共享数据会话 (ID: ${existingSessionId})。` +
              `每个用户同时只能有 1 个共享数据会话。` +
              `请先关闭现有会话，或使用独立会话模式（不设置 sharedUserData）。`
          ) as Error & { code?: string; existingSessionId?: string; userId?: number };
          (error as unknown as Record<string, unknown>).code = 'SHARED_SESSION_EXISTS';
          (error as unknown as Record<string, unknown>).existingSessionId = existingSessionId;
          (error as unknown as Record<string, unknown>).userId = userId;
          throw error;
        }
        state.userSharedBrowsers.delete(userId);
        logger.info(`清理失效的共享浏览器记录 (userId: ${userId})`);
      }
    }

    // 用户数据目录只由 userId / sessionId 推导，绝不采用调用方传入的路径：
    // 关闭会话时会对它做递归删除，让外部指定等于开放任意目录删除
    const userDataDir = calculateUserDataDir(userId, sessionId, sharedUserData);
    ensureUserDataDir(userDataDir);
    options.userDataDir = userDataDir;

    // 启动参数白名单的最后一道保险：gRPC 入口已经拒绝过非白名单参数（见 grpc/launch-request.schema.ts），
    // 这里兜住以后可能新增的、绕过入口校验直接调用 launchBrowser 的内部路径
    if (options.args?.length) {
      const rejectedArgs = rejectDisallowedBrowserArgs(options.args);
      if (rejectedArgs.length > 0) {
        logger.warn(`忽略白名单外的浏览器启动参数 (sessionId: ${sessionId}): ${rejectedArgs.join(' ')}`);
        options.args = options.args.filter(isBrowserArgAllowed);
      }
    }

    if (!options.fingerprintOptions) {
      options.fingerprintOptions = { enabled: true };
    }
    const fingerprint = generateFingerprint(options);
    if (fingerprint && !options.userAgent) {
      options.userAgent = fingerprint.fingerprint.navigator.userAgent;
    } else if (fingerprint && options.userAgent) {
      // 用户提供了自定义 userAgent，同步到 fingerprint 对象中
      // 否则 FingerprintInjector.attachFingerprintToPuppeteer 会在页面层面覆盖自定义 UA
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
    logger.info(`Initial session config for ${sessionId}: ${JSON.stringify(initialConfig)}`);
    if (options.proxy) {
      const newProxyUrl = await ProxyChain.anonymizeProxy(options.proxy);
      options.proxy = newProxyUrl;
    }

    const puppeteerOptions = await convertPuppeteerOptionsFn(options);
    let launchTimedOut = false;
    const browserPromise = puppeteer.launch(puppeteerOptions as Parameters<typeof puppeteer.launch>[0]);
    const timeoutPromise = new Promise<never>((_, reject) => {
      setTimeout(() => {
        launchTimedOut = true;
        reject(new Error(`启动浏览器超时 (${timeout}ms)`));
      }, timeout);
    });

    let browser: import('puppeteer').Browser;
    try {
      browser = await Promise.race([browserPromise, timeoutPromise]);
    } catch (launchError: unknown) {
      if (launchTimedOut) {
        browserPromise
          .then(async (orphanedBrowser) => {
            try {
              const proc = orphanedBrowser.process();
              if (proc && proc.pid) {
                process.kill(proc.pid, 'SIGKILL');
                logger.warn(`已清理超时启动的孤儿浏览器进程 (PID: ${proc.pid}, sessionId: ${sessionId})`);
              }
              await orphanedBrowser.close().catch((e: unknown) => {
                logger.debug('Error closing orphaned browser:', (e as Error)?.message);
              });
            } catch (killErr: unknown) {
              logger.warn(`清理超时孤儿浏览器进程失败 (sessionId: ${sessionId}):`, killErr);
            }
          })
          .catch(() => {
            // 兜底防未处理 rejection：内部清理已各自记日志
          });
      }
      throw launchError;
    }

    // 紧跟着登记 pid（#93）：机器端被强杀后，下次启动靠它找回并清理遗留的浏览器进程。
    // 必须在任何其它 await 之前做，否则进程在登记前被杀就又留下一个没人认识的浏览器
    recordBrowserPid(sessionId, browser.process()?.pid, userDataDir);

    try {
      await setupSessionDownloads(browser, sessionId);
    } catch (downloadError: unknown) {
      logger.warn(`Failed to initialize download management (sessionId: ${sessionId}):`, downloadError);
    }

    const primaryPage = (await browser.pages())[0];
    if (options.viewport && primaryPage) {
      try {
        await primaryPage.setViewport(options.viewport);
        logger.info(`Viewport 已设置: ${options.viewport.width}x${options.viewport.height}`);
      } catch (viewportError: unknown) {
        logger.warn('设置 Viewport 失败:', viewportError);
      }
    }
    if (options.timezone && primaryPage) {
      try {
        await primaryPage.emulateTimezone(options.timezone);
        logger.info(`时区已设置: ${options.timezone}`);
      } catch (timezoneError: unknown) {
        logger.warn('设置时区失败:', timezoneError);
      }
    }

    if (options.storageStatePath || options.storageState) {
      try {
        let storageState = options.storageState;
        if (options.storageStatePath && !storageState) {
          // storageStatePath 指的是 machine 上的文件：只允许数据目录 / 系统临时目录，内容也要过 schema
          const storageStateFile = resolvePathInsideRoots(options.storageStatePath, [CONFIG.dataDir, os.tmpdir()]);
          if (!storageStateFile) {
            throw new Error(`storageStatePath 必须位于数据目录或系统临时目录内: ${options.storageStatePath}`);
          }
          logger.info(`从文件加载 storageState: ${storageStateFile}`);
          const storageContent = await fs.readFile(storageStateFile, 'utf-8');
          storageState = storageStateFileSchema.parse(JSON.parse(storageContent));
        }
        if (storageState?.cookies?.length && primaryPage) {
          try {
            // cookies 已经在 gRPC 入口归一过（expires 是数字、会话 cookie 不带 expires），
            // CDP 对参数类型很挑，类型不对整批 cookie 都会被拒
            await primaryPage.setCookie(...storageState.cookies);
            logger.info(`Cookies 设置成功 (${storageState.cookies.length} 个)`);
          } catch (cookieError: unknown) {
            logger.warn('设置 Cookies 失败:', cookieError);
          }
        }
        if (storageState?.origins?.length && primaryPage) {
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

    {
      const disconnectAction = () =>
        state
          .closeBrowser(sessionId)
          .catch((error: unknown) => logger.error(`关闭断开连接的浏览器时出错 (sessionId: ${sessionId}):`, error));
      browser.on('targetchanged', handleTargetChangeHandler(sessionId) as unknown as Parameters<typeof browser.on>[1]);
      browser.on('disconnected', createDisconnectHandler(sessionId, options.proxy ?? '', disconnectAction));
      logger.info(`已设置浏览器事件监听 (sessionId: ${sessionId})`);

      // ===== 新 Tab 初始化：指纹 + 页面辅助脚本 =====
      // 复用会话启动时生成的同一份 fingerprint 对象（同 seed 确定性），无指纹会话会跳过指纹注入
      // 在"目标附加"时注册完才放行页面（#28），早于任何客户端对该 Tab 的导航；
      // 预注入失败时降级为 targetcreated 路径逐条注册（PR #31），不影响启动
      try {
        await attachPageInitHandlers(
          browser as unknown as Parameters<typeof attachPageInitHandlers>[0],
          sessionId,
          fingerprint,
          {
            timezone: options.timezone,
            // 新 Tab 的远端光标跟主页面用同一个开关：校准预览或已校准时才显示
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
    try {
      if (primaryPage) {
        primaryPage.on('dialog', (dialog) => observeRemoteDialog(sessionId, dialog));
        // 文件选择拦截接不上不影响启动。observeRemoteFileChooser 是 async 且这里不等待，
        // 必须自己兜住 rejection，否则会变成进程级的未处理拒绝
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
        logger.info(`focusin & mouse tracking injected on primaryPage for session ${sessionId}`);
      }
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

    const browserWSEndpoint = browser.wsEndpoint();
    const wsUrl = new URL(browserWSEndpoint);
    const port = parseInt(wsUrl.port, 10);
    const wsPath = wsUrl.pathname;
    const now = Date.now();
    const primaryPageTarget = primaryPage?.target() as unknown as { _targetId?: string } | undefined;
    state.sessions.set(sessionId, {
      port,
      browser: browser as unknown as Browser,
      path: wsPath,
      lastActivity: now,
      startTime: now,
      wsEndpoint: browserWSEndpoint,
      config: initialConfig,
      fingerprint: fingerprint ?? undefined,
      userId,
      sessionId,
      sharedUserData,
      userDataDir,
      activePageId: primaryPageTarget?._targetId,
    });

    // 会话已注册：开始计时，超时仍无客户端接入则关闭浏览器释放并发槽
    scheduleConnectTimeout(state, sessionId, state.closeBrowser);
    logger.info(
      `浏览器已启动 (sessionId: ${sessionId}, port: ${port}, path: ${wsPath}, userDataDir: ${userDataDir}, sharedUserData: ${sharedUserData})`
    );

    if (sharedUserData && userId) {
      state.userSharedBrowsers.set(userId, sessionId);
      logger.info(`注册共享浏览器 (userId: ${userId}, sessionId: ${sessionId})`);
    }

    const screenshotUrl = await state.takeScreenshot(sessionId);
    return { browserWSEndpoint, port, path: wsPath, screenshotUrl };
  } catch (error: unknown) {
    logger.error(`启动浏览器失败 (sessionId: ${sessionId}):`, error);
    await cleanupFailedLaunch(state, sessionId);
    throw error;
  }
}

function cleanupSessionMaps(state: LifecycleState, sessionId: string): void {
  state.sessions.delete(sessionId);
  state.connections.delete(sessionId);
  if (state.disconnectionTimers.has(sessionId)) {
    clearTimeout(state.disconnectionTimers.get(sessionId)!);
    state.disconnectionTimers.delete(sessionId);
  }
  clearConnectTimer(state, sessionId);
}

export async function cleanupFailedLaunch(state: LifecycleState, sessionId: string): Promise<void> {
  const session = state.sessions.get(sessionId);
  if (session && session.browser) {
    try {
      // 远程会话没有本机进程（process() 为 null），connect 的浏览器 close 会终止远端浏览器
      const isRemote = Boolean(session.remote);
      if (isRemote || session.browser.process() != null) {
        await session.browser.close();
        logger.info(`Cleaned up potentially dangling browser process for failed launch (sessionId: ${sessionId})`);
      }
    } catch (closeError: unknown) {
      logger.warn(`清理失败启动的浏览器时出错 (sessionId: ${sessionId}):`, closeError);
    }
  }
  if (session?.remote) {
    // 兜底关闭远端会话：第三方按运行时长计费，孤儿会话一直在烧钱。失败也只记日志，别挡住后面的清理
    try {
      await closeRemoteSessionResources(sessionId, session.remote);
    } catch (remoteCloseError: unknown) {
      logger.warn(`清理失败启动的远程会话时出错 (sessionId: ${sessionId}):`, remoteCloseError);
    }
  }
  cleanupSessionMaps(state, sessionId);
  removeBrowserPid(sessionId);
  logger.info(`Cleaned up session state for failed launch (sessionId: ${sessionId})`);
}

/**
 * 关闭会话。reason 只在机器主动回收时传（空闲超时 / 资源紧张），会跟着 sessionClosed 事件上报给管理端；
 * 不传时事件参数和以前完全一致。
 */
export function closeBrowser(state: LifecycleState, sessionId: string, reason?: SessionCloseReason): Promise<boolean> {
  // 在途保护（#90）：显式关闭、断连事件里的 disconnectAction、断连定时器可能几乎同时到达，
  // 以前两个调用都能通过「会话存在」的检查，sessionClosed 被上报两次。
  // 已经有在途的关闭就直接复用它：所有调用方拿到同一个结果，关闭逻辑只跑一次
  const inFlight = state.closingSessions.get(sessionId);
  if (inFlight) {
    logger.info(`关闭浏览器：该会话已有一次关闭在进行中，复用它 (sessionId: ${sessionId})`);
    return inFlight;
  }

  // 先登记再执行：关闭逻辑放到下一个微任务里，保证它开始跑之前 Map 里已经有记录。
  // 回收原因同理：browser.close() 期间客户端 socket 就会断，那时 handleDisconnection 必须已经查得到
  if (reason) {
    setReclaimReason(state, sessionId, reason);
  }
  const closing = (async () => {
    await Promise.resolve();
    try {
      return await performCloseBrowser(state, sessionId, reason);
    } finally {
      // 无论成功、失败还是抛错都摘掉在途标记；之后再调用走「会话不存在 → false」
      state.closingSessions.delete(sessionId);
      clearReclaimReason(state, sessionId);
    }
  })();
  state.closingSessions.set(sessionId, closing);
  return closing;
}

async function performCloseBrowser(
  state: LifecycleState,
  sessionId: string,
  reason?: SessionCloseReason
): Promise<boolean> {
  const sessionRef = state.sessions.get(sessionId);
  if (!sessionRef) {
    logger.warn(`关闭浏览器：会话不存在 (sessionId: ${sessionId})`);
    return false;
  }
  const userDataDir = sessionRef.userDataDir;
  const isSharedUserData = sessionRef.sharedUserData;
  const sessionUserId = sessionRef.userId;
  const sessionStartTime = sessionRef.startTime;
  const sessionSharedUserData = sessionRef.sharedUserData;

  try {
    const connection = state.connections.get(sessionId);
    let totalConnectedTime = connection ? connection.totalConnectedTime : 0;
    if (!connection && sessionStartTime) {
      totalConnectedTime = Math.floor((Date.now() - sessionStartTime) / 1000);
    }

    if (sessionSharedUserData && sessionUserId) {
      const registeredSessionId = state.userSharedBrowsers.get(sessionUserId);
      if (registeredSessionId === sessionId) {
        state.userSharedBrowsers.delete(sessionUserId);
        logger.info(`清理共享浏览器记录 (userId: ${sessionUserId}, sessionId: ${sessionId})`);
      }
    }

    // 远程会话：先兜底关闭远端会话（防孤儿计费），再 browser.close()（connect 的浏览器 close 会终止远端）。
    // 两条各自 try/catch：一条失败不能挡住另一条
    if (sessionRef.remote) {
      try {
        await closeRemoteSessionResources(sessionId, sessionRef.remote);
      } catch (remoteCloseError: unknown) {
        logger.warn(`关闭远程会话的远端资源失败 (sessionId: ${sessionId}):`, remoteCloseError);
      }
    }

    try {
      await sessionRef.browser.close();
    } catch (closeErr: unknown) {
      logger.error(`关闭浏览器进程失败 (sessionId: ${sessionId}):`, closeErr);
      try {
        const proc = sessionRef.browser.process();
        if (proc && proc.pid) {
          process.kill(proc.pid, 'SIGKILL');
          logger.warn(`已强制终止浏览器进程 (PID: ${proc.pid}, sessionId: ${sessionId})`);
        }
      } catch (killErr: unknown) {
        logger.warn(`强制终止浏览器进程失败 (sessionId: ${sessionId}):`, killErr);
      }
    }

    await new Promise((resolve) => setTimeout(resolve, 500));

    if (userDataDir && !isSharedUserData) {
      try {
        // 最后一道保险：只清理用户数据根目录自己的子目录，路径不对就拒绝删除并留下日志
        const safeDir = resolvePathInsideRoots(userDataDir, [getUserDataRoot()]);
        if (!safeDir) {
          logger.error(`拒绝清理用户数据目录：不在用户数据根目录内 (sessionId: ${sessionId}): ${userDataDir}`);
        } else if (fsSync.existsSync(safeDir)) {
          fsSync.rmSync(safeDir, { recursive: true, force: true });
          logger.info(`已清理独立会话的用户数据目录 (sessionId: ${sessionId}): ${safeDir}`);
        }
      } catch (error: unknown) {
        logger.error(`清理用户数据目录失败 (sessionId: ${sessionId}):`, error);
      }
    }

    // 共享会话：目录整棵保留（登录状态要留），只在该用户最后一个共享会话关闭时清缓存清单（B-09）。
    // 同一用户同时只有一个共享会话（SHARED_LAUNCH 时会拒绝第二个），这里再查一次登记表防竞态；
    // 开关（SHARED_CLEANUP_ON_CLOSE）与「清单外一个都不删」都在 storage-usage.service 里
    if (
      userDataDir &&
      isSharedUserData &&
      sessionUserId !== undefined &&
      !state.userSharedBrowsers.has(sessionUserId)
    ) {
      try {
        const { maybeCleanupSharedCachesOnClose } = await import('./services/storage-usage.service.js');
        await maybeCleanupSharedCachesOnClose(userDataDir, sessionId);
      } catch (error: unknown) {
        logger.warn(`清理共享目录缓存失败（目录保留） (sessionId: ${sessionId}):`, error);
      }
    }

    cleanupSessionMaps(state, sessionId);
    try {
      const { fileService } = await import('./services/file.service.js');
      await fileService.cleanupSessionFiles(sessionId);
    } catch (cleanupError: unknown) {
      logger.warn(`清理会话临时文件失败 (${sessionId}):`, cleanupError);
    }
    removeSessionDownloads(sessionId);

    removeBrowserPid(sessionId);
    // 没有原因时不要多传一个 undefined：监听方（以及现有测试）按两个参数匹配
    if (reason) {
      state.emit('sessionClosed', sessionId, totalConnectedTime, reason);
    } else {
      state.emit('sessionClosed', sessionId, totalConnectedTime);
    }
    logger.info(
      `浏览器已关闭 (sessionId: ${sessionId}, 总连接时长: ${totalConnectedTime}秒${reason ? `, 原因: ${reason}` : ''})`
    );
    return true;
  } catch (error: unknown) {
    logger.error(`关闭浏览器失败 (sessionId: ${sessionId}):`, error);

    if (sessionSharedUserData && sessionUserId) {
      state.userSharedBrowsers.delete(sessionUserId);
      logger.info(`清理共享浏览器记录 (userId: ${sessionUserId}, sessionId: ${sessionId})`);
    }

    cleanupSessionMaps(state, sessionId);
    removeBrowserPid(sessionId);
    return false;
  }
}

export async function closeAllBrowsers(
  state: LifecycleState,
  closeBrowserFn: (sessionId: string) => Promise<boolean>,
  stopActivityReportingFn: () => void
): Promise<void> {
  const promises: Promise<boolean>[] = [];
  for (const sessionId of state.sessions.keys()) {
    promises.push(closeBrowserFn(sessionId));
  }

  await Promise.all(promises);
  logger.info('所有浏览器实例已关闭');

  stopActivityReportingFn();
}
