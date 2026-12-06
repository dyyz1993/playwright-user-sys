import { WebSocket, RawData } from 'ws';
import { z } from 'zod';
import { browserService, SessionConfig } from '../browser.service.js';
import { Page, Frame } from 'puppeteer-core';
import { logger } from '@shared/utils/logger.js';
import { sessionFocusEmitter } from '../utils.js';
import { activeEventConnections } from './events-types.js';
import type { EventConnectionInfo } from './events-types.js';
import { sendNotification, sendConfigSync, sendResponse, sendSessionEndedMessage } from './events-helpers.js';
import {
  handleFileUploadStart,
  handleFileUploadChunk,
  handleFileList,
  handleBrowseDir,
  handleGetThumbnail,
  handleFileInjectInBrowser,
  handleInjectFile,
} from './events-file-ops.js';
import { handleRawFocusEvent, mapEventType, mapRawEventType } from './events-focus.js';
import { handleMouseEvents, handleNavigate, handleGoBack, handleGoForward, handleReload } from './events-mouse.js';
import { handleTabAction, handlePaste } from './events-tab.js';
import { formatZodIssues } from '@shared/utils/validation.js';
import type { TabActionData } from './events-types.js';
import {
  wsEnvelopeSchema,
  mouseDataSchema,
  keyDataSchema,
  wrappedEventSchema,
  clipShapeInputSchema,
  inputMessageSchema,
  fileUploadStartSchema,
  fileUploadChunkSchema,
  browseDirSchema,
  fileInjectInBrowserSchema,
  injectFileSchema,
  tabMessageSchema,
  navigateMessageSchema,
  pasteMessageSchema,
  WS_MESSAGE_MAX_BYTES,
} from '../schemas/ws-events.schema.js';

export { activeEventConnections } from './events-types.js';

/**
 * 串行链上每一步的时间上限。处理函数卡住不返回时（比如关标签页），到点就放行下一条，
 * 否则这条连接上后面的所有输入都会一直排队。必须大于链内已有的内部超时
 * （PAGE_LOAD_TIMEOUT 30 秒、NAVIGATION_TIMEOUT 15 秒），不然正常的慢导航会被当成卡住。
 */
export const eventProcessing = { stepTimeoutMs: 45_000 };

/** 跑一步并限时：超时就拒绝（由链上的 catch 记日志），卡住的那个 promise 不取消、也不再等 */
function runStepWithTimeout<T>(sessionId: string, step: () => Promise<T>): Promise<T> {
  const timeoutMs = eventProcessing.stepTimeoutMs;
  if (!(timeoutMs > 0)) return step();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timedOut = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error(`Event step timed out after ${timeoutMs}ms for session ${sessionId}`)),
      timeoutMs
    );
    timer.unref(); // 不要拖住进程退出
  });
  return Promise.race([step(), timedOut]).finally(() => clearTimeout(timer));
}

export async function handleEventsConnection(ws: WebSocket, sessionId: string): Promise<void> {
  logger.info(`Handling new '/events' connection for session ${sessionId}`);

  let page: Page | null = null;
  let currentConfig: SessionConfig | null = null;
  let connectionInfo: EventConnectionInfo | null = null;

  try {
    page = await browserService.getSessionPage(sessionId);
    if (!page || page.isClosed()) {
      logger.warn(`Session ${sessionId}: Page unavailable or closed. Closing '/events' socket.`);
      ws.close(1011, 'Session invalid or page unavailable');
      return;
    }

    currentConfig = browserService.getSessionConfig(sessionId);

    if (!currentConfig) {
      logger.error(`Session ${sessionId}: Failed to get initial config. Closing '/events' socket.`);
      ws.close(1011, 'Failed to initialize session config');
      return;
    }

    connectionInfo = {
      page,
      sessionId,
      config: { ...currentConfig },
      listeners: {},
    };
    activeEventConnections.set(ws, connectionInfo);

    let lastClipboardContent = '';
    const clipboardPollInterval = setInterval(async () => {
      const conn = activeEventConnections.get(ws);
      if (!conn || conn.page.isClosed() || ws.readyState !== WebSocket.OPEN) {
        clearInterval(clipboardPollInterval);
        return;
      }
      try {
        const result = await conn.page
          .evaluate(() => {
            const fileEvent = window.__fileInputClickEvent;
            if (fileEvent && Date.now() - fileEvent.timestamp < 3000) {
              window.__fileInputClickEvent = null;
              return { filechooser: true, accept: fileEvent.accept, multiple: fileEvent.multiple };
            }
            const clip = window.__clipboardContent || '';
            return { filechooser: false, clipboard: clip };
          })
          .catch(() => ({ filechooser: false, clipboard: '' }));

        if (result.filechooser) {
          const r = result as { filechooser: true; accept: string | null; multiple: boolean };
          sendNotification(ws, 'filechooser', {
            message: 'Remote browser requests file selection',
            accept: r.accept || null,
            multiple: r.multiple || false,
          });
        } else if (result.clipboard && result.clipboard !== lastClipboardContent) {
          lastClipboardContent = result.clipboard;
          sendNotification(ws, 'clipboard', { text: result.clipboard });
        }
      } catch {
        try {
          const freshPage = await browserService.getSessionPage(sessionId);
          if (freshPage) {
            const conn = activeEventConnections.get(ws);
            if (conn) conn.page = freshPage;
          }
        } catch (_recoverErr: unknown) {
          logger.debug('Failed to recover page for clipboard polling:', (_recoverErr as Error)?.message);
        }
      }
    }, 2000);
    connectionInfo._clipboardPollInterval = clipboardPollInterval;
    logger.info(
      `Stored '/events' connection for session ${sessionId} with initial config: ${JSON.stringify(currentConfig)}`
    );

    sendConfigSync(ws, currentConfig);

    connectionInfo.listeners.pageCloseHandler = () => handlePageCloseOrCrash(ws, sessionId, 'browser_closed');
    connectionInfo.listeners.pageCrashHandler = () => handlePageCloseOrCrash(ws, sessionId, 'browser_crashed');
    connectionInfo.listeners.frameNavigatedHandler = (frame: Frame) => {
      if (page && !page.isClosed() && frame === page.mainFrame()) {
        const url = frame.url();
        if (!url.startsWith('about:') && !url.startsWith('data:')) {
          logger.info(`Navigation detected for session ${sessionId}: ${url}`);
          sendNotification(ws, 'navigationChanged', { url });
        }
      }
    };
    page.once('close', connectionInfo.listeners.pageCloseHandler);
    page.once('crash', connectionInfo.listeners.pageCrashHandler);
    page.on('framenavigated', connectionInfo.listeners.frameNavigatedHandler);
    logger.info(`Attached page listeners for ${sessionId}`);

    const boundFocusHandler = handleRawFocusEvent.bind(null, page, ws, sessionId) as () => void;
    sessionFocusEmitter.off(`rawFocusEvent:${sessionId}`, boundFocusHandler);
    sessionFocusEmitter.on(`rawFocusEvent:${sessionId}`, boundFocusHandler);
    connectionInfo.listeners.rawFocusHandler = boundFocusHandler;
    logger.info(`Subscribed to raw focus events for session ${sessionId}`);

    connectionInfo.listeners.configUpdateListener = (updatedSessionId: string, newConfig: SessionConfig) => {
      if (updatedSessionId === sessionId) {
        const conn = activeEventConnections.get(ws);
        if (conn) {
          logger.info(`Config updated via service for session ${sessionId}:`, newConfig);
          conn.config = { ...newConfig };
          sendConfigSync(ws, newConfig);
        }
      }
    };
    browserService.on('configUpdated', connectionInfo.listeners.configUpdateListener);
    logger.info(`Attached browserService 'configUpdated' listener for ${sessionId}`);

    // 消息按到达顺序串行处理：按下 / 抬起 / 点击、上传的分片、粘贴前后依赖这个顺序
    let processingChain: Promise<void> = Promise.resolve();
    ws.on('message', (message: RawData) => {
      browserService.updateSessionActivity(sessionId);
      browserService.updateActivity(sessionId); // 空闲巡检看的是 connection.lastActivity（#99）
      processingChain = processingChain
        .then(() => runStepWithTimeout(sessionId, () => handleIncomingEventMessage(ws, message)))
        .catch((error: unknown) => {
          logger.error(`Event processing chain failed for session ${sessionId}:`, error);
        });
    });

    ws.on('close', (code, reason) => {
      logger.info(`'/events' WebSocket closed for session ${sessionId}. Code: ${code}, Reason: ${String(reason)}`);
      cleanupEventConnection(ws);
    });

    ws.on('error', (error) => {
      logger.error(`'/events' WebSocket error for session ${sessionId}:`, error);
      cleanupEventConnection(ws);
    });
  } catch (error: unknown) {
    logger.error(`Error setting up '/events' connection for session ${sessionId}:`, error);
    ws.close(1011, 'Internal server error during event setup');
    if (connectionInfo) {
      cleanupEventConnection(ws);
    } else {
      activeEventConnections.delete(ws);
    }
  }
}

/**
 * 校验 + 分发一条入站消息。导出只是为了单测，外部请走 handleEventsConnection。
 *
 * 热路径（鼠标移动、按键）每条都会走到这里，所以只做一次 safeParse、通过后把原对象
 * 交给处理函数，不做额外的拷贝或转换；校验失败只忽略，绝不抛错、绝不断连接。
 */
export async function handleIncomingEventMessage(ws: WebSocket, message: RawData): Promise<void> {
  const connectionInfo = activeEventConnections.get(ws);
  if (!connectionInfo) {
    logger.warn('Received message for a non-tracked WebSocket connection.');
    return;
  }
  const { page, sessionId } = connectionInfo;
  if (page.isClosed()) {
    logger.warn(`Received message for session ${sessionId}, but page is closed.`);
    cleanupEventConnection(ws);
    return;
  }

  let eventType = 'unknown';
  let requestType = 'unknown';

  try {
    const text = message.toString();
    if (Buffer.byteLength(text) > WS_MESSAGE_MAX_BYTES) {
      logger.warn(`'/events' message from session ${sessionId} exceeds ${WS_MESSAGE_MAX_BYTES} bytes, dropped`);
      return;
    }
    const raw: unknown = JSON.parse(text);
    const envelopeResult = wsEnvelopeSchema.safeParse(raw);
    if (!envelopeResult.success) {
      logger.warn(
        `Dropping malformed '/events' message from session ${sessionId}: ${envelopeResult.error.issues[0]?.message}`
      );
      sendResponse(ws, 'unknown', { success: false, error: 'Malformed message' });
      return;
    }
    const eventData = envelopeResult.data;

    eventType = eventData.type;
    requestType = eventType;
    const data = eventData.data;

    logger.info(`Received event from session ${sessionId}:`, eventType, data);

    // ---- 热路径：只校验用到的字段，失败就忽略 ----
    if (RAW_MOUSE_TYPES.has(eventType) || RAW_KEY_TYPES.has(eventType)) {
      const hotData = data === undefined ? {} : data;
      const hotResult = (RAW_KEY_TYPES.has(eventType) ? keyDataSchema : mouseDataSchema).safeParse(hotData);
      if (!hotResult.success) {
        logger.debug(
          `Ignoring invalid hot event '${eventType}' from session ${sessionId}: ${hotResult.error.issues[0]?.message}`
        );
        return;
      }
      // 必须等处理函数返回：下面的下一条消息（比如 mouseup）排在它后面
      await handleMouseEvents(
        mapRawEventType(eventType),
        isRecord(hotData) ? hotData : {},
        page,
        ws,
        sessionId,
        requestType
      );
      return;
    }

    switch (eventType) {
      case 'fileUploadStart': {
        const parsed = parseControlMessage(fileUploadStartSchema, data, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType);
          return;
        }
        await handleFileUploadStart(ws, sessionId, parsed);
        break;
      }

      case 'fileUploadChunk': {
        const parsed = parseControlMessage(fileUploadChunkSchema, data, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType);
          return;
        }
        await handleFileUploadChunk(ws, sessionId, parsed);
        break;
      }

      case 'fileList':
        await handleFileList(ws, sessionId, requestType);
        break;

      case 'browseDir':
      case 'getThumbnail': {
        // viewer 发 {type,data:{path}}，老客户端把 path 放顶层，两种都认
        const parsed = parseControlMessage(browseDirSchema, eventData, sessionId, eventType);
        if (!parsed) {
          sendResponse(ws, requestType, { success: false, error: 'Access denied: path not allowed' });
          return;
        }
        const requestedPath = parsed.path ?? parsed.data?.path;
        if (!requestedPath) {
          // browseDir 缺 path 时沿用原来的默认根目录 '/'；getThumbnail 缺 path 没法读文件
          if (eventType === 'browseDir') {
            await handleBrowseDir(ws, '/', requestType);
            return;
          }
          sendResponse(ws, requestType, { success: false, error: 'Missing path' });
          return;
        }
        if (eventType === 'browseDir') {
          await handleBrowseDir(ws, requestedPath, requestType);
        } else {
          await handleGetThumbnail(ws, requestedPath, requestType);
        }
        break;
      }

      case 'updateClip':
      case 'event': {
        const innerEvent = eventData.event ?? eventData;
        const innerResult = wrappedEventSchema.safeParse(innerEvent);
        if (!innerResult.success) {
          logger.debug(`Ignoring malformed wrapped event from session ${sessionId}`);
          return;
        }
        const innerType = innerResult.data.type;
        const innerData = innerResult.data.data ?? {};
        const mappedType = mapEventType(innerType);

        if (WRAPPED_MOUSE_TYPES.has(innerType) || WRAPPED_KEY_TYPES.has(innerType)) {
          const hotResult = (WRAPPED_KEY_TYPES.has(innerType) ? keyDataSchema : mouseDataSchema).safeParse(innerData);
          if (!hotResult.success) {
            logger.debug(
              `Ignoring invalid hot event '${innerType}' from session ${sessionId}: ${hotResult.error.issues[0]?.message}`
            );
            return;
          }
          await handleMouseEvents(mappedType, isRecord(innerData) ? innerData : {}, page, ws, sessionId, requestType);
          return;
        }

        if (innerType === 'input') {
          // 热路径与控制类的折中：输入法上屏也会高频发，失败同样忽略，但保留 warn 级别便于排查
          const parsed = parseControlMessage(inputMessageSchema, innerData, sessionId, 'input');
          if (!parsed) {
            sendInvalidResponse(ws, requestType);
            return;
          }
          await handleMouseEvents(mappedType, parsed, page, ws, sessionId, requestType);
          return;
        }

        if (innerType === 'updateClip') {
          const clipResult = clipShapeInputSchema.safeParse(innerData);
          if (!clipResult.success) {
            logger.warn(
              `Ignoring invalid updateClip from session ${sessionId}: ${clipResult.error.issues[0]?.message}`
            );
            return;
          }
          // 沿用原有行为：updateClip 不改 session config，也不回响应
          return;
        }

        // init / touch* 等没有处理逻辑的内层类型：照旧交给 handleMouseEvents 走它的 default 分支
        handleMouseEvents(mappedType, isRecord(innerData) ? innerData : {}, page, ws, sessionId, requestType);
        return;
      }

      case 'paste': {
        const parsed = parseControlMessage(pasteMessageSchema, eventData, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType);
          return;
        }
        // data 缺失时回退传整个消息，兼容旧客户端顶层字段 {type:'paste',text:'...'}
        await handlePaste(ws, sessionId, parsed.data ?? parsed, requestType);
        break;
      }

      case 'fileInjectInBrowser': {
        const parsed = parseControlMessage(fileInjectInBrowserSchema, data, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType);
          return;
        }
        await handleFileInjectInBrowser(ws, sessionId, parsed);
        break;
      }

      case 'injectFile': {
        const parsed = parseControlMessage(injectFileSchema, eventData, sessionId, eventType);
        if (!parsed) {
          sendNotification(ws, 'injectResult', { success: false, error: 'Invalid fileId' });
          return;
        }
        await handleInjectFile(ws, sessionId, parsed.fileId, parsed.selector ?? 'input[type="file"]', page);
        break;
      }

      case 'tab': {
        // action / tabId 可能在顶层，也可能在 data 里
        const top = tabMessageSchema.safeParse(eventData);
        const nested = eventData.data === undefined ? top : tabMessageSchema.safeParse(eventData.data);
        if (!top.success || !nested.success) {
          const failed = top.success ? nested : top;
          logger.warn(`Ignoring invalid 'tab' message from session ${sessionId}: ${failed.error?.issues[0]?.message}`);
          return;
        }
        const tabData: TabActionData = {
          action: top.data.action ?? nested.data.action,
          tabId: top.data.tabId ?? nested.data.tabId,
        };
        await handleTabAction(ws, sessionId, page, tabData, requestType);
        break;
      }

      case 'page.goto':
      case 'navigate': {
        const parsed = parseControlMessage(navigateMessageSchema, data, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType);
          return;
        }
        await handleNavigate(ws, sessionId, page, parsed, requestType);
        break;
      }

      case 'goBack':
        await handleGoBack(ws, page, requestType);
        break;

      case 'goForward':
        await handleGoForward(ws, page, requestType);
        break;

      case 'reload':
        await handleReload(ws, page, requestType);
        break;

      default:
        logger.warn(`Unhandled event type received: ${eventType}`);
        sendResponse(ws, requestType, {
          success: false,
          error: `Unhandled event type: ${eventType}`,
        });
    }
  } catch (error: unknown) {
    logger.error(
      `Failed to parse or handle incoming message for session ${sessionId} (event type: ${eventType}):`,
      error
    );
    sendResponse(ws, requestType, {
      success: false,
      error: `Failed to process message: ${(error as Error).message}`,
    });
    if ((error as Error).message.includes('Target closed')) {
      handlePageCloseOrCrash(ws, sessionId, 'browser_closed');
    }
  }
}

const RAW_MOUSE_TYPES = new Set(['mousemove', 'mousedown', 'mouseup', 'click', 'wheel', 'mousewheel']);
const RAW_KEY_TYPES = new Set(['keydown', 'keyup']);
const WRAPPED_MOUSE_TYPES = new Set([
  'mousedown',
  'mousemove',
  'mouseup',
  'click',
  'wheel',
  'mousewheel',
  'contextmenu',
]);
const WRAPPED_KEY_TYPES = new Set(['keydown', 'keyup']);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/** 控制类消息：校验失败返回 null 并记 warn，由调用方决定怎么回错 */
function parseControlMessage<T>(schema: z.ZodType<T>, input: unknown, sessionId: string, eventType: string): T | null {
  const result = schema.safeParse(input);
  if (!result.success) {
    logger.warn(`Ignoring invalid '${eventType}' message from session ${sessionId}: ${formatZodIssues(result.error)}`);
    return null;
  }
  return result.data;
}

function sendInvalidResponse(ws: WebSocket, requestType: string): void {
  sendResponse(ws, requestType, { success: false, error: 'Invalid message' });
}

function cleanupEventConnection(ws: WebSocket): void {
  const connectionInfo = activeEventConnections.get(ws);
  if (connectionInfo) {
    const { page, sessionId, listeners } = connectionInfo;
    logger.info(`Cleaning up '/events' connection for session ${sessionId}`);

    if (connectionInfo._clipboardPollInterval) {
      clearInterval(connectionInfo._clipboardPollInterval);
    }
    const functionName = '_emitFocusEvent_' + sessionId.replace(/\W/g, '_');

    if (!page.isClosed()) {
      if (listeners.pageCloseHandler) page.off('close', listeners.pageCloseHandler);
      if (listeners.pageCrashHandler) page.off('crash', listeners.pageCrashHandler);
      if (listeners.frameNavigatedHandler) page.off('framenavigated', listeners.frameNavigatedHandler);
      page
        .evaluate((fnName) => {
          const win = window as unknown as Record<string, unknown>;
          const flagName = `_focusListenerAttached_${fnName}`;
          if (win[flagName]) {
            if (win[fnName]) {
              document.removeEventListener('focusin', win[fnName] as EventListener);
            }
            win[flagName] = false;
          }
        }, functionName)
        .catch((e: unknown) => {
          logger.debug('Error removing focus listener during cleanup:', (e as Error)?.message);
        });
    }

    if (listeners.configUpdateListener) {
      browserService.off('configUpdated', listeners.configUpdateListener);
      logger.info(`Removed browserService 'configUpdated' listener for ${sessionId}`);
    }

    if (listeners.rawFocusHandler) {
      sessionFocusEmitter.off(`rawFocusEvent:${sessionId}`, listeners.rawFocusHandler);
      logger.info(`Removed rawFocusEvent listener for ${sessionId}`);
    }

    activeEventConnections.delete(ws);
    logger.info(`'/events' connection removed for session ${sessionId}. Remaining: ${activeEventConnections.size}`);
  } else {
    logger.warn('Cleanup called for a non-tracked WebSocket connection.');
  }
  if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
    ws.close(1000, 'Event cleanup complete');
  }
}

function handlePageCloseOrCrash(ws: WebSocket, sessionId: string, reason: string): void {
  logger.warn(`Page closed or crashed for session ${sessionId}. Reason: ${reason}. Closing '/events' socket.`);
  sendSessionEndedMessage(ws, reason);
  cleanupEventConnection(ws);
}
