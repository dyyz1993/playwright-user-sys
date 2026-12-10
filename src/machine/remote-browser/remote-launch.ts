import fs from 'fs/promises';
import os from 'os';
import puppeteerStealth from 'puppeteer-extra';
import type { BrowserFingerprintWithHeaders } from 'fingerprint-generator';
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
 * 启动截图的等待上限（毫秒）。来历：启动时实测 0.65~1.2 秒；真实网关上见过挂 33 秒、直到页面被关才报
 * TargetCloseError——实测慢在 CDP 大消息的传输（同一条连接上回 98 KB 要 2.5 秒、回 400 KB 15 秒没回来），
 * 测试机负载高时一张 61 KB 的截图要 20~60 秒，不是截图本身慢。
 * 启动到点不等了（screenshotUrl 给 undefined，会话照常就绪）；没截完的图不取消——
 * takeScreenshot 自己会存盘并经 sessionScreenshot 回报管理端。
 */
const REMOTE_SCREENSHOT_TIMEOUT_MS = 5_000;

// ---------------------------------------------------------------------------
// 启动步骤打点（PR-1b）：每一步 CDP 往返 debug 级记耗时，收尾打一条汇总。
// 远程启动是一长串串行 CDP 往返，没有打点就没法定位「十秒花在哪」。
// ---------------------------------------------------------------------------

interface LaunchStepTimer {
  /** 给一个进行中的 promise 记一步耗时；失败也记（带 失败 标记）后原样上抛 */
  mark<T>(step: string, promise: Promise<T>): Promise<T>;
  summary(): void;
}

function createLaunchStepTimer(sessionId: string): LaunchStepTimer {
  const startedAt = Date.now();
  const steps: string[] = [];
  const mark = <T>(step: string, promise: Promise<T>): Promise<T> => {
    const stepStart = Date.now();
    const record = (suffix = ''): void => {
      const ms = Date.now() - stepStart;
      steps.push(`${step}=${ms}ms${suffix}`);
      logger.debug(`远程启动步骤 ${step}${suffix} 耗时 ${ms}ms (sessionId: ${sessionId})`);
    };
    return (async () => {
      try {
        const value = await promise;
        record();
        return value;
      } catch (error: unknown) {
        record(' 失败');
        throw error;
      }
    })();
  };
  return {
    mark,
    summary: () => {
      logger.debug(
        `远程启动步骤汇总 total=${Date.now() - startedAt}ms [${steps.join(', ')}] (sessionId: ${sessionId})`
      );
    },
  };
}

// ---------------------------------------------------------------------------
// UA 版本对齐（PR-1b）：指纹生成器给出的 Chrome 主版本（如 142）与远端浏览器真实主版本
// （browser.version()，如 152）可能差好几个大版本。只把版本号串里的主版本换掉，
// 其余指纹特征保持不变；Firefox / Safari 指纹没有 Chrome 版本号，自然不动。
// ---------------------------------------------------------------------------

/** 从 browser.version()（product 串，如 "Chrome/152.0.6792.0"）里取出 Chrome 主版本 */
export function extractChromeMajor(browserVersion: string): string | undefined {
  return browserVersion.match(/(?:HeadlessChrome|Chrome|Chromium)\/(\d+)/)?.[1];
}

/** 版本串（"142" / "142.0.7444.0"）的主版本换成 major，其余段保持 */
function replaceVersionMajor(version: string, major: string): string {
  return version.replace(/^(\d+)(?=\.|$)/, major);
}

/** UA 类文本里所有 Chrome 系版本号（Chrome/142.0.0.0）的主版本换成 major，其余段保持 */
function replaceChromeVersionsInText(text: string, major: string): string {
  return text.replace(
    /(HeadlessChrome|Chrome|Chromium)\/(\d+)((?:\.\d+){0,3})/g,
    (_match, name: string, _oldMajor: string, rest: string) => `${name}/${major}${rest}`
  );
}

/** userAgentData 的品牌是否为真实的 Chrome 系品牌（GREASE 品牌 "Not(A:Brand" 之类是故意乱写的，不动） */
function isRealChromeBrand(brand: string): boolean {
  return brand.includes('Chrome') || brand.includes('Chromium');
}

/**
 * 把指纹里的 UA / appVersion / userAgentData 品牌版本的主版本对齐到远端浏览器真实主版本。
 * 只动版本号里的主版本段；指纹里没有 Chrome 版本号（Firefox / Safari 指纹）时什么都不改。
 * 返回是否真的改了东西。
 */
export function alignFingerprintWithRemoteBrowser(
  fingerprint: BrowserFingerprintWithHeaders,
  browserVersion: string,
  sessionId: string
): boolean {
  const major = extractChromeMajor(browserVersion);
  if (!major) {
    logger.debug(
      `远端浏览器版本无法解析出 Chrome 主版本，UA 保持指纹原值 (sessionId: ${sessionId}, version: ${browserVersion})`
    );
    return false;
  }
  let changed = false;
  const nav = fingerprint.fingerprint.navigator;
  if (typeof nav.userAgent === 'string') {
    const aligned = replaceChromeVersionsInText(nav.userAgent, major);
    if (aligned !== nav.userAgent) {
      nav.userAgent = aligned;
      changed = true;
    }
  }
  if (typeof nav.appVersion === 'string') {
    const aligned = replaceChromeVersionsInText(nav.appVersion, major);
    if (aligned !== nav.appVersion) {
      nav.appVersion = aligned;
      changed = true;
    }
  }
  const uaData = nav.userAgentData;
  if (uaData) {
    for (const brand of [...(uaData.brands ?? []), ...(uaData.fullVersionList ?? [])]) {
      if (isRealChromeBrand(brand.brand)) {
        const aligned = replaceVersionMajor(brand.version, major);
        if (aligned !== brand.version) {
          brand.version = aligned;
          changed = true;
        }
      }
    }
    if (typeof uaData.uaFullVersion === 'string') {
      const aligned = replaceVersionMajor(uaData.uaFullVersion, major);
      if (aligned !== uaData.uaFullVersion) {
        uaData.uaFullVersion = aligned;
        changed = true;
      }
    }
  }
  if (fingerprint.headers?.['User-Agent']) {
    const aligned = replaceChromeVersionsInText(fingerprint.headers['User-Agent'], major);
    if (aligned !== fingerprint.headers['User-Agent']) {
      fingerprint.headers['User-Agent'] = aligned;
      changed = true;
    }
  }
  if (changed) {
    logger.info(`UA 主版本已对齐到远端浏览器 ${major} (sessionId: ${sessionId}, ua: ${nav.userAgent})`);
  } else {
    logger.debug(`指纹里没有 Chrome 版本号可对齐，UA 保持原值 (sessionId: ${sessionId})`);
  }
  return changed;
}

// ---------------------------------------------------------------------------
// 主页面初始化脚本的合并（PR-1b）：原来剪贴板 / 文件点击拦截 / 反检测各注册一次
// evaluateOnNewDocument、各 evaluate 一次，一次 CDP 往返在广域网上就是几十到几百毫秒。
// 三份脚本互不重叠、各自幂等，合并成一次注册 + 一次当前文档求值，注册顺序不变。
// ---------------------------------------------------------------------------

/** 主页面上的文件选择点击拦截（拦下真实弹窗、记录 __fileInputClickEvent 供 /events 轮询上报） */
function interceptFileInputClicks(): void {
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
}

/**
 * 页面函数转脚本源码。esbuild 的 keepNames 可能给函数包 __name(...)（页面里没有这个函数），
 * 脚本里出现时在最前面补一个空实现，与 page-init-scripts 的 bundlerHelperShim 同一招。
 */
function inlineScriptOf(fn: () => void): string {
  const source = `(${fn.toString()})();`;
  return source.includes('__name(') ? `globalThis.__name ??= ((target) => target);\n${source}` : source;
}

/** 新文档一次注册完的初始化脚本：剪贴板 → 文件点击拦截 → 反检测（顺序与合并前一致） */
function buildPrimaryPageInitScript(): string {
  return [CLIPBOARD_INTERCEPTOR_SCRIPT, inlineScriptOf(interceptFileInputClicks), ANTI_DETECTION_SCRIPT].join('\n');
}

/** 当前文档一次补上的脚本：剪贴板 + 反检测（文件点击拦截只对新文档里的点击有意义） */
function buildPrimaryPageCurrentDocScript(): string {
  return `${CLIPBOARD_INTERCEPTOR_SCRIPT}\n${ANTI_DETECTION_SCRIPT}`;
}

/**
 * 远程浏览器启动路径（PR-1）：
 * 选 provider → REST 创建远程会话 → puppeteer.connect 上去 → 页面级设置（viewport / UA /
 * cookies / storageState 都是页面级 CDP，connect 之后照样能用）→ 注册 SessionInfo。
 *
 * 与本地路径刻意不同的点：
 * - 不调用 recordBrowserPid：远程会话没有本机浏览器进程；
 * - 不建 userDataDir、不走 ProxyChain：登录态和代理链都是本机概念；
 * - 不做 setupSessionDownloads：下载落在浏览器所在机器的磁盘上，本机管理不到；
 * - 不做文件选择器观察：filePaths 是机器本机路径，文件上传在云端会话入口就被
 *   remote-file-guard 拒绝，这个 observer 在远端是纯开销；
 * - stealth 里依赖 launch（启动参数、二进制补丁）的部分在 connect 路径上不存在，
 *   反检测只有页面级的 ANTI_DETECTION_SCRIPT / 指纹注入，这是已知的弱化点；
 * - keepalive 定时器兜住云侧空闲回收，ping 失败按断线处理。
 *
 * 启动耗时（PR-1b）：远程启动是一长串串行 CDP 往返（实测 9～18 秒，本地中位 1.95 秒）。
 * 互不依赖的步骤并行发起，多次 evaluateOnNewDocument / evaluate 合并成一次；
 * 每步 debug 打点看耗时。依赖关系（为什么这样分批）：
 * - browser.pages() 与 browser.version() 是浏览器级 CDP，与指纹生成（纯 CPU）互不依赖 → 第一波；
 * - UA 对齐要赶在任何 UA 生效（setUserAgent / 预注入 / 指纹注入）之前 → 第一波之后；
 * - 第二波一次并行发起全部注入类步骤：页面级设置（UA / 视口 / 时区）∥ 浏览器级预注入 ∥
 *   主页面辅助脚本（焦点 / 鼠标 / 剪贴板+文件拦截+反检测）∥ 指纹注入——互相没有顺序依赖
 *   （页面级 CDP 各写各的值、脚本注册互不读对方结果）；指纹最慢（实测 2.4~4.5s，库内部
 *   7 次串行往返），其余步骤都藏在它的窗口里；
 * - 会话注册提前到第二波之前：截图按 sessionId 找会话，注册后立刻发起、与第二波并行，
 *   藏进指纹注入的时间窗（再省 0.65~1.2s；代价与边界见注册处注释）；
 * - storageState 里的 goto 是导航，等第二波（页面级设置 + 指纹注入）全部落地后串行执行。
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
  const timer = createLaunchStepTimer(sessionId);

  let created: RemoteProviderSession | undefined;
  let browser: import('puppeteer').Browser | undefined;
  // 厂商按会话存活时间计费：以「发出创建请求」的时刻为起点最接近账单，连接完成后再记就漏掉了启动耗时
  const createRequestedAt = Date.now();
  try {
    created = await timer.mark(
      'provider.createSession',
      provider.createSession({
        sessionId,
        viewport: options.viewport,
        userAgent: options.userAgent,
        headless: options.headless,
      })
    );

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
      const timeoutTimer = setTimeout(() => {
        reject(new Error(`远程浏览器连接超时 (${REMOTE_CONNECT_TIMEOUT_MS}ms)`));
      }, REMOTE_CONNECT_TIMEOUT_MS);
      timeoutTimer.unref();
    });
    browser = await timer.mark('puppeteer.connect', Promise.race([connectPromise, timeoutPromise]));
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

  // ---- 浏览器级事件：断线按会话结束处理 + 兜底关远端 ----
  // 连接一建立就挂上（原来挂在页面设置之后），断线窗口只会更小。四种情况分开：
  // - 关闭流程（closeBrowser 在途）触发的 disconnected：预期内（browser.close() 本来就断 CDP），只打 INFO；
  // - 会话还没注册就断（启动途中）：启动会跟着失败并走兜底关远端，单独打 WARN 让它可见；
  // - 注册过、但会话已随关闭清掉之后的迟到事件：安静收尾（INFO），不打扰；
  // - 其余（厂商回收 / 网络断开）：打 WARN，并以 remote_disconnected 上报结束原因，
  //   管理端（PR-2b）靠这个字符串把结束原因记进费用流水
  let sessionRegistered = false;
  browser.on('targetchanged', handleTargetChangeHandler(sessionId) as unknown as Parameters<typeof browser.on>[1]);
  browser.on('disconnected', () => {
    if (state.closingSessions.has(sessionId)) {
      logger.info(`远程浏览器已关闭 (sessionId: ${sessionId})`);
      return;
    }
    if (!sessionRegistered) {
      logger.warn(`远程浏览器在启动途中断开，本次启动将失败并兜底关闭远端会话 (sessionId: ${sessionId})`);
      return;
    }
    if (!state.sessions.has(sessionId)) {
      logger.info(`远程浏览器已关闭 (sessionId: ${sessionId})`);
      return;
    }
    logger.warn(
      `远程浏览器 CDP 连接已断开，按会话结束处理（远端浏览器可能仍在运行，将尝试关闭远端会话） (sessionId: ${sessionId})`
    );
    state
      .closeBrowser(sessionId, 'remote_disconnected')
      .catch((error: unknown) => logger.error(`关闭断开连接的浏览器时出错 (sessionId: ${sessionId}):`, error));
  });

  // ---- 连接之后（第一波 → 第二波 + storageState + 截图）整体兜底：任何一步失败都不能把
  // 远端会话留在云上 ----
  // 带 keepAlive 的适配器（如 hyperbrowser）在我们断开连接后不会跟着停，没人 closeSession 就会
  // 一直计费到时长上限。catch 里按 sessionRegistered 分流：注册（在第二波开始前）失败走
  // closeSession 兜底（与 connect 失败同一条路径），注册后失败走正常关闭（带 sessionClosed 事件）。
  try {
    // ---- 第一波并行：取初始页面 + 取远端浏览器版本（都是浏览器级 CDP，互不依赖）。
    // 指纹生成是纯 CPU，趁两个 CDP 往返在飞的时候算，不占串行时间。 ----
    const pagesPromise = timer.mark('browser.pages', browser.pages());
    const versionPromise = timer.mark(
      'browser.version',
      Promise.resolve(browser.version?.())
        .then((version) => (typeof version === 'string' ? version : undefined))
        .catch((error: unknown) => {
          logger.debug(`获取远端浏览器版本失败，跳过 UA 对齐 (sessionId: ${sessionId}):`, (error as Error)?.message);
          return undefined;
        })
    );

    // ---- 页面级设置：与本地路径的 primaryPage 处理保持一致 ----
    // UA 版本对齐（PR-1b）只作用于「指纹生成器生成的 UA」。调用方显式传的 userAgent 原样生效、
    // 什么都不改写（UA / appVersion / brands / 请求头都保持原样，哪怕和远端真实版本对不上——
    // 这是调用方自己的选择）：与本地路径 --user-agent= 原样生效一致。理由：兜底档只是资源不够
    // 时的落点，同一个脚本因为这次落在本地还是云端而拿到不同的 UA，调用方没法预期、也没法排查。
    const explicitUserAgent = options.userAgent;
    const fingerprint = generateFingerprint(options);
    // 对齐必须赶在任何 UA 生效（setUserAgent / 预注入 / 指纹注入）之前
    const realBrowserVersion = await versionPromise;
    if (fingerprint) {
      if (explicitUserAgent) {
        // 显式 UA：指纹侧同步显式值（原有行为），保持各级注入一致；其余指纹特征一律不动
        fingerprint.fingerprint.navigator.userAgent = explicitUserAgent;
        if (fingerprint.headers?.['User-Agent']) {
          fingerprint.headers['User-Agent'] = explicitUserAgent;
        }
      } else {
        // UA 来自指纹生成器：先把主版本对齐到远端浏览器，再落 options.userAgent
        // （setUserAgent / 预注入 / 指纹注入用的都是对齐后的这一份）
        if (realBrowserVersion) {
          alignFingerprintWithRemoteBrowser(fingerprint, realBrowserVersion, sessionId);
        }
        options.userAgent = fingerprint.fingerprint.navigator.userAgent;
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

    const primaryPage = (await pagesPromise)[0];

    // ---- 会话注册提前到第二波之前：启动截图（注册后立刻发起）能藏进第二波最慢一步
    //（指纹注入 2.4~4.5s）的时间窗里，端到端再省 0.65~1.2s。代价与边界：
    // - 「已注册未就绪」窗口从 ~0 变宽到第二波时长（约 3~4.5s）：管理端主动关单个会话可能
    //   落在启动中途，结果与以前相同（客户端拿到已关会话后重试）；资源压力回收只挑有客户端
    //   连接的会话（listIdleSessions 走 state.connections），启动中、从未接入的会话不会被选中；
    // - 从未有客户端接入的会话其 sessionClosed 时长会多算第二波的时间（计费按 createRequestedAt
    //   起算，不受影响）；
    // - 启动截图对带 storageState 的会话变成 about:blank / 加载中，而不是最后一个 origin 页面
    //   （登录态页不再进管理端截图）。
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
    // 注册成功：之后的失败走「正常关闭」兜底，不再是 closeSession 直关
    sessionRegistered = true;

    // 会话已注册：等待客户端接入的超时与本地路径一致
    scheduleConnectTimeout(state, sessionId, state.closeBrowser);

    // 保活：兜住云侧空闲回收；ping 失败 = 我们的 CDP 连接已经不在了，
    // 按断线结束会话并上报 remote_disconnected（与 disconnected 事件同因同因由）
    startRemoteKeepalive(sessionId, browser as unknown as { target(): { createCDPSession(): Promise<unknown> } }, {
      intervalMs: CONFIG.remoteKeepalivePingMs,
      onDown: (downSessionId) => {
        void state.closeBrowser(downSessionId, 'remote_disconnected').catch((error: unknown) => {
          logger.error(`远程会话保活失败后的关闭出错 (sessionId: ${downSessionId}):`, error);
        });
      },
    });

    // 启动截图：注册后立刻发起，与第二波并行（截图的是 about:blank，注入不改它的画面）
    const screenshotPromise = timer.mark('takeScreenshot', state.takeScreenshot(sessionId));

    // ---- 第二波：互相之间没有顺序依赖（页面级 CDP 各写各的值、脚本注册互不读对方结果），
    // 一次全部并行发起：页面设置（UA / 视口 / 时区）∥ 浏览器级预注入 ∥ 主页面辅助脚本
    //（焦点 / 鼠标 / 剪贴板+文件拦截+反检测）∥ 指纹注入。指纹最慢（实测 2.4~4.5s，库内部
    // 7 次串行往返），提前到这里让其余步骤都藏在它的窗口里；每步各自兜错，一步失败不挡其余。 ----
    // 闭包里用局部量：options 的属性在闭包里拿不到 TS 的收窄
    const initialUserAgent = options.userAgent;
    const initialViewport = options.viewport;
    const initialTimezone = options.timezone;
    const wave2Tasks: Promise<void>[] = [];
    if (primaryPage) {
      primaryPage.on('dialog', (dialog) => observeRemoteDialog(sessionId, dialog));
      // 远程会话不做文件选择器观察：filePaths 是机器本机路径，handleFileChooserSelect 对远程会话
      // 直接回结构化错误（remote-file-guard），这个 observer 在远端是纯开销
      if (initialUserAgent) {
        // 本地路径用 --user-agent 启动参数，远程只能页面级设置
        wave2Tasks.push(
          timer.mark(
            'page.setUserAgent',
            (async () => {
              try {
                await primaryPage.setUserAgent(initialUserAgent);
              } catch (uaError: unknown) {
                logger.warn(`设置 UserAgent 失败 (sessionId: ${sessionId}):`, uaError);
              }
            })()
          )
        );
      }
      if (initialViewport) {
        wave2Tasks.push(
          timer.mark(
            'page.setViewport',
            (async () => {
              try {
                await primaryPage.setViewport(initialViewport);
                logger.info(`Viewport 已设置: ${initialViewport.width}x${initialViewport.height}`);
              } catch (viewportError: unknown) {
                logger.warn('设置 Viewport 失败:', viewportError);
              }
            })()
          )
        );
      }
      if (initialTimezone) {
        wave2Tasks.push(
          timer.mark(
            'page.emulateTimezone',
            (async () => {
              try {
                await primaryPage.emulateTimezone(initialTimezone);
                logger.info(`时区已设置: ${initialTimezone}`);
              } catch (timezoneError: unknown) {
                logger.warn('设置时区失败:', timezoneError);
              }
            })()
          )
        );
      }
      // 焦点桥（监听脚本 + binding）
      wave2Tasks.push(
        timer.mark(
          'page.focusin',
          injectFocusinScript(sessionId, primaryPage as unknown as import('puppeteer-core').Page).catch(
            (focusErr: unknown) => {
              logger.warn(`Failed to inject focusin on primaryPage for session ${sessionId}:`, focusErr);
            }
          )
        )
      );
      wave2Tasks.push(
        timer.mark(
          'page.mouseTracking',
          injectMouseTrackingScript(
            primaryPage as unknown as import('puppeteer-core').Page,
            initialConfig.remoteCursorPreview === true
          ).catch((mouseErr: unknown) => {
            logger.warn(`Failed to inject mouse tracking on primaryPage for session ${sessionId}:`, mouseErr);
          })
        )
      );
      wave2Tasks.push(
        timer.mark(
          'page.initScripts',
          (async () => {
            try {
              await primaryPage.evaluateOnNewDocument(buildPrimaryPageInitScript());
            } catch (initErr: unknown) {
              logger.warn(
                `Failed to inject clipboard/file-input/anti-detection init scripts on primary page (session: ${sessionId}):`,
                initErr
              );
            }
            try {
              await primaryPage.evaluate(buildPrimaryPageCurrentDocScript());
              logger.info(`Anti-detection injects applied on primaryPage for session ${sessionId}`);
            } catch (curDocErr: unknown) {
              logger.warn(
                `Failed to apply clipboard/anti-detection on primaryPage current document (session: ${sessionId}):`,
                curDocErr
              );
            }
          })()
        )
      );
      if (fingerprint) {
        wave2Tasks.push(
          timer.mark(
            'page.fingerprint',
            (async () => {
              try {
                await applyFingerprintToPage(primaryPage as unknown as import('puppeteer').Page, fingerprint);
                logger.info(`Fingerprint injected on primaryPage for session ${sessionId}`);
              } catch (fpErr: unknown) {
                logger.warn(`Failed to inject fingerprint on primaryPage (session: ${sessionId}):`, fpErr);
              }
            })()
          )
        );
      }
    }
    wave2Tasks.push(
      timer.mark(
        'browser.preInject',
        (async () => {
          try {
            await attachPageInitHandlers(
              browser as unknown as Parameters<typeof attachPageInitHandlers>[0],
              sessionId,
              fingerprint,
              {
                timezone: initialTimezone,
                // 远程会话：新页面不再挂文件选择器观察（只为本机文件上传服务，见文件头注释）
                remoteSession: true,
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
        })()
      )
    );
    await Promise.all(wave2Tasks);

    // ---- storageState：里面逐个 origin 的 goto 是导航，等第二波（页面级设置 + 指纹注入）
    // 全部落地后再串行执行，不与脚本注入抢页面 ----
    if ((options.storageStatePath || options.storageState) && primaryPage) {
      await timer.mark(
        'storageState',
        (async () => {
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
        })()
      );
    }

    logger.info(
      `远程浏览器已就绪 (sessionId: ${sessionId}, provider: ${provider.name}, providerSessionId: ${created.providerSessionId ?? '-'})`
    );
    // 启动截图最多等 REMOTE_SCREENSHOT_TIMEOUT_MS：到点还没截完就让启动照常完成（会话其实
    // 早就可用了，不能让建会话的 RPC 跟着 page.screenshot 挂住），screenshotUrl 给 undefined。
    // 没截完的图不取消——takeScreenshot 自己会存盘并经 sessionScreenshot 回报管理端（会话已
    // 注册，管理端能更新；会话若已关，只是更新一条已关闭会话的截图地址，无害）。
    const screenshotTimeoutPromise = new Promise<undefined>((resolve) => {
      const screenshotTimeoutTimer = setTimeout(() => resolve(undefined), REMOTE_SCREENSHOT_TIMEOUT_MS);
      screenshotTimeoutTimer.unref();
    });
    const screenshotUrl = await Promise.race([screenshotPromise, screenshotTimeoutPromise]);
    timer.summary();
    // remote 带出远端信息：gRPC SessionResponse 用它回 remote_provider / remote_session_id / remote_started_at_ms
    return { browserWSEndpoint: created.wsEndpoint, port: 0, path: '', screenshotUrl, remote };
  } catch (error: unknown) {
    if (sessionRegistered) {
      // 注册之后才失败（注入 / 截图每步都各自兜了错，理论上只剩同步错误）：走正常关闭路径，
      // 带上远端清理与 sessionClosed 事件
      await state.closeBrowser(sessionId).catch((closeError: unknown) => {
        logger.error(`远程会话注册后初始化失败，关闭会话出错 (sessionId: ${sessionId}):`, closeError);
      });
    } else {
      // 注册之前任何一步失败：远端会话还没有人去关（keepAlive 型适配器不会跟着停，
      // 会一直计费到时长上限），和 connect 失败走同一条兜底路径，错误原样上抛
      if (created?.providerSessionId) {
        try {
          await provider.closeSession(created.providerSessionId);
          logger.warn(`远程会话初始化失败，已兜底关闭远端会话 (sessionId: ${sessionId}, provider: ${provider.name})`);
        } catch (closeError: unknown) {
          logger.error(
            `远程会话初始化失败，兜底关闭远端会话也失败（可能产生孤儿计费会话） (sessionId: ${sessionId}, provider: ${provider.name}):`,
            closeError
          );
        }
      }
      // 本地这侧的 CDP 连接也释放：此时代码里还没有任何会话 / 浏览器记录，不关就泄漏
      try {
        await browser.close();
      } catch (closeError: unknown) {
        logger.debug(`初始化失败后释放本地 CDP 连接失败 (sessionId: ${sessionId}):`, (closeError as Error)?.message);
      }
    }
    throw error;
  }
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
