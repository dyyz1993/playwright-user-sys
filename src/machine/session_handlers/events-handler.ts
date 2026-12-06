import { WebSocket, RawData } from 'ws';
import { z } from 'zod';
import { browserService, SessionConfig } from '../browser.service.js';
import { Page, Frame } from 'puppeteer-core';
import { logger } from '@shared/utils/logger.js';
import { sessionFocusEmitter } from '../utils.js';
import { safeSendWithCallback } from '../../utils/ws-backpressure.js';
import { activeEventConnections } from './events-types.js';
import type { EventConnectionInfo, TabActionData } from './events-types.js';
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
import { handleDialogRespond } from './events-dialog.js';
import { handleFileChooserSelect, handleSetFormControl } from './events-form.js';
import { handlePageFind } from './events-page.js';
import { handleDownloadContent, handleDownloadList, handleSavePdf } from './events-downloads.js';
import { handleRawFocusEvent, mapEventType, mapRawEventType } from './events-focus.js';
import { handleMouseEvents, handleNavigate, handleGoBack, handleGoForward, handleReload } from './events-mouse.js';
import { handleTabAction, handlePaste, handleRemoteClipboard } from './events-tab.js';
import { injectFocusinScript, injectMouseTrackingScript } from './page-inject.js';
import { formatZodIssues } from '@shared/utils/validation.js';
import {
  wsEnvelopeSchema,
  mouseDataSchema,
  keyDataSchema,
  wrappedEventSchema,
  clipShapeSchema,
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
  sessionConfigInputSchema,
  calibrateRemoteCursorSchema,
  remoteClipboardSchema,
  dialogRespondSchema,
  fileChooserSelectSchema,
  setFormControlSchema,
  pageFindSchema,
  downloadContentSchema,
  WS_MESSAGE_MAX_BYTES,
} from '../schemas/ws-events.schema.js';
import type { ClipRect } from '../schemas/ws-events.schema.js';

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
    closeSupersededEventConnections(ws, sessionId);
    browserService.handleConnection(sessionId);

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
    }, 750);
    connectionInfo._clipboardPollInterval = clipboardPollInterval;
    const activityInterval = setInterval(() => browserService.updateActivity(sessionId), 1000);
    connectionInfo._activityInterval = activityInterval;
    logger.info(
      `Stored '/events' connection for session ${sessionId} with initial config: ${JSON.stringify(currentConfig)}`
    );

    sendConfigSync(ws, currentConfig);
    sendTabList(ws, sessionId);

    connectionInfo.listeners.pageCloseHandler = (closedPage?: Page) =>
      handlePageCloseOrCrash(ws, sessionId, 'browser_closed', closedPage ?? page ?? undefined);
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

    let boundFocusHandler = handleRawFocusEvent.bind(null, page, ws, sessionId) as () => void;
    sessionFocusEmitter.off(`rawFocusEvent:${sessionId}`, boundFocusHandler);
    sessionFocusEmitter.on(`rawFocusEvent:${sessionId}`, boundFocusHandler);
    connectionInfo.listeners.rawFocusHandler = boundFocusHandler;
    logger.info(`Subscribed to raw focus events for session ${sessionId}`);

    connectionInfo.listeners.configUpdateListener = async (updatedSessionId: string, newConfig: SessionConfig) => {
      if (updatedSessionId === sessionId) {
        const conn = activeEventConnections.get(ws);
        if (conn) {
          logger.info(`Config updated via service for session ${sessionId}:`, newConfig);
          conn.config = { ...newConfig };
          sendConfigSync(ws, newConfig);
          void injectMouseTrackingScript(
            conn.page,
            newConfig.remoteCursor === true || newConfig.remoteCursorPreview === true
          );
        }
      }
    };
    browserService.on('configUpdated', connectionInfo.listeners.configUpdateListener);
    logger.info(`Attached browserService 'configUpdated' listener for ${sessionId}`);

    connectionInfo.listeners.tabSwitchedListener = async (switchedSessionId: string, newPage: Page) => {
      if (switchedSessionId !== sessionId) return;
      const conn = activeEventConnections.get(ws);
      if (!conn || conn.page === newPage || newPage.isClosed()) return;

      const previousPage = conn.page;
      if (!previousPage.isClosed()) {
        if (conn.listeners.pageCloseHandler) previousPage.off('close', conn.listeners.pageCloseHandler);
        if (conn.listeners.pageCrashHandler) previousPage.off('crash', conn.listeners.pageCrashHandler);
        if (conn.listeners.frameNavigatedHandler)
          previousPage.off('framenavigated', conn.listeners.frameNavigatedHandler);
      }
      if (conn.listeners.rawFocusHandler) {
        sessionFocusEmitter.off(`rawFocusEvent:${sessionId}`, conn.listeners.rawFocusHandler);
      }

      page = newPage;
      conn.page = newPage;
      lastClipboardContent = '';
      if (conn.listeners.pageCloseHandler) newPage.once('close', conn.listeners.pageCloseHandler);
      if (conn.listeners.pageCrashHandler) newPage.once('crash', conn.listeners.pageCrashHandler);
      if (conn.listeners.frameNavigatedHandler) newPage.on('framenavigated', conn.listeners.frameNavigatedHandler);

      boundFocusHandler = handleRawFocusEvent.bind(null, newPage, ws, sessionId) as () => void;
      sessionFocusEmitter.on(`rawFocusEvent:${sessionId}`, boundFocusHandler);
      conn.listeners.rawFocusHandler = boundFocusHandler;

      await injectFocusinScript(sessionId, newPage);
      logger.info(`Events connection switched to active tab for session ${sessionId}`);
    };
    browserService.on('tabSwitched', connectionInfo.listeners.tabSwitchedListener);

    connectionInfo.listeners.tabListChangedListener = (changedSessionId: string) => {
      if (changedSessionId === sessionId) sendTabList(ws, sessionId);
    };
    browserService.on('tabListChanged', connectionInfo.listeners.tabListChangedListener);

    connectionInfo.listeners.cursorCalibrationFailedListener = (failedSessionId, failure) => {
      if (failedSessionId === sessionId) {
        sendNotification(ws, 'cursorCalibrationFailed', failure);
      }
    };
    browserService.on('cursorCalibrationFailed', connectionInfo.listeners.cursorCalibrationFailedListener);

    // 消息按到达顺序串行处理：按下 / 抬起 / 点击、上传的分片、粘贴前后依赖这个顺序
    let processingChain: Promise<void> = Promise.resolve();
    ws.on('message', (message: RawData) => {
      browserService.updateSessionActivity(sessionId);
      browserService.updateActivity(sessionId); // 空闲巡检看的是 connection.lastActivity（#99）
      if (isDialogRespondMessage(message)) {
        // 对话框会挡住页面脚本，排在一次慢的文件上传后面再回应就超时了，所以不排队
        void handleIncomingEventMessage(ws, message).catch((error: unknown) => {
          logger.error(`Failed to prioritize dialog response for session ${sessionId}:`, error);
        });
        return;
      }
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

/** 只为了决定要不要插队，解析失败的消息留给后面的校验去回 Malformed */
function isDialogRespondMessage(message: RawData): boolean {
  try {
    const payload: unknown = JSON.parse(message.toString());
    return typeof payload === 'object' && payload !== null
      ? (payload as { type?: unknown }).type === 'dialogRespond'
      : false;
  } catch {
    return false;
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
  let requestId: string | number | undefined;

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
    // chrome-viewer 给每条请求带 requestId，响应原样带回去才能对上是哪条请求
    requestId = toRequestId(eventData.requestId);

    const wrappedType = isRecord(eventData.event) ? eventData.event.type : undefined;
    const rawEventType = eventType === 'event' ? wrappedType : eventType;
    if (rawEventType === 'mousemove' || rawEventType === 'wheel') {
      logger.debug(`Received high-frequency input for session ${sessionId}`, {
        type: rawEventType,
      });
    } else {
      logger.info(`Received event from session ${sessionId}:`, eventType, data);
    }

    // ---- 热路径：只校验用到的字段，失败就忽略 ----
    if (RAW_MOUSE_TYPES.has(eventType) || RAW_KEY_TYPES.has(eventType)) {
      // chrome-viewer 把坐标 / 按键直接放在消息顶层（没有 data），SDK 放在 data 里，两种都认
      const hotData = data === undefined ? eventData : data;
      const hotResult = (RAW_KEY_TYPES.has(eventType) ? keyDataSchema : mouseDataSchema).safeParse(hotData);
      if (!hotResult.success) {
        logger.debug(
          `Ignoring invalid hot event '${eventType}' from session ${sessionId}: ${hotResult.error.issues[0]?.message}`
        );
        return;
      }
      // 串行处理，必须等处理函数返回（下面的下一条消息比如 mouseup 排在它后面）；带 requestId：chrome-viewer 的按键是等回包的（mousemove 不带 requestId，照旧不回包）
      await handleMouseEvents(
        mapRawEventType(eventType),
        isRecord(hotData) ? hotData : {},
        page,
        ws,
        sessionId,
        requestType,
        requestId
      );
      return;
    }

    switch (eventType) {
      // ---- viewer：远端光标校准、裁剪、配置 ----
      case 'calibrateRemoteCursor': {
        const parsed = parseControlMessage(calibrateRemoteCursorSchema, eventData, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType, requestId);
          return;
        }
        // 旧版 viewer 把 action 放在顶层，chrome-viewer 放在 data 里
        if (parsed.data?.action === 'cancel' || parsed.action === 'cancel') {
          await browserService.cancelRemoteCursorCalibration(sessionId);
          break;
        }
        const challenge = await browserService.startRemoteCursorCalibration(sessionId, page);
        if (challenge) {
          sendNotification(ws, 'cursorCalibrationChallenge', {
            nonce: challenge.nonce,
            x: challenge.x,
            y: challenge.y,
            index: challenge.index,
            total: challenge.total,
            timeoutMs: 10000,
          });
        }
        break;
      }

      case 'updateClip': {
        // 标准格式是 {type:'updateClip',data:{...}}；也认把四个字段直接摊在消息顶层的写法
        await applyClipUpdate(ws, sessionId, requestType, requestId, data === undefined ? eventData : data);
        break;
      }

      case 'updateConfig': {
        await applyConfigUpdate(ws, sessionId, requestType, requestId, data);
        break;
      }

      // ---- 文件上传 / 浏览 ----
      case 'fileUploadStart': {
        const parsed = parseControlMessage(fileUploadStartSchema, data, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType, requestId);
          return;
        }
        await handleFileUploadStart(ws, sessionId, parsed, requestType, requestId);
        break;
      }

      case 'fileUploadChunk': {
        const parsed = parseControlMessage(fileUploadChunkSchema, data, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType, requestId);
          return;
        }
        await handleFileUploadChunk(ws, sessionId, parsed, requestType, requestId);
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

      // ---- 包装在 event 里的消息（remote-control.html） ----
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

        // viewer 把 updateClip / updateConfig 也包在 event 里发。clip 的四个字段可能摊在 event 上
        // （remote-control.html 的 sendEvent），而校验会丢掉 schema 之外的字段，所以要从原始对象里取
        if (innerType === 'updateClip') {
          const clipSource =
            isRecord(innerData) && innerData.x !== undefined
              ? innerData
              : isRecord(innerEvent)
                ? innerEvent
                : innerData;
          await applyClipUpdate(ws, sessionId, requestType, requestId, clipSource);
          return;
        }
        if (innerType === 'updateConfig') {
          await applyConfigUpdate(ws, sessionId, requestType, requestId, innerData);
          return;
        }

        if (WRAPPED_MOUSE_TYPES.has(innerType) || WRAPPED_KEY_TYPES.has(innerType)) {
          const hotResult = (WRAPPED_KEY_TYPES.has(innerType) ? keyDataSchema : mouseDataSchema).safeParse(innerData);
          if (!hotResult.success) {
            logger.debug(
              `Ignoring invalid hot event '${innerType}' from session ${sessionId}: ${hotResult.error.issues[0]?.message}`
            );
            return;
          }
          const handled = await handleMouseEvents(
            mappedType,
            isRecord(innerData) ? innerData : {},
            page,
            ws,
            sessionId,
            requestType,
            requestId
          );
          await verifyCursorCalibration(ws, sessionId, page, handled, mappedType);
          return;
        }

        if (innerType === 'input') {
          // 热路径与控制类的折中：输入法上屏也会高频发，失败同样忽略，但保留 warn 级别便于排查
          const parsed = parseControlMessage(inputMessageSchema, innerData, sessionId, 'input');
          if (!parsed) {
            sendInvalidResponse(ws, requestType, requestId);
            return;
          }
          // 串行处理：打字期间（每字 30~80ms）后面的按键要排队；chrome-viewer 的输入是等回包的
          await handleMouseEvents(mappedType, parsed, page, ws, sessionId, requestType, requestId);
          return;
        }

        // keyPress / touch* 等内层类型：照旧交给 handleMouseEvents（keyPress 是 chrome-viewer 等回包的）
        await handleMouseEvents(
          mappedType,
          isRecord(innerData) ? innerData : {},
          page,
          ws,
          sessionId,
          requestType,
          requestId
        );
        return;
      }

      case 'paste': {
        const parsed = parseControlMessage(pasteMessageSchema, eventData, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType, requestId);
          return;
        }
        // data 缺失时回退传整个消息，兼容旧客户端顶层字段 {type:'paste',text:'...'}
        await handlePaste(ws, sessionId, parsed.data ?? parsed, requestType, requestId);
        break;
      }

      // ---- viewer：远端剪贴板、对话框、文件选择、表单控件、页内查找 ----
      case 'remoteClipboard': {
        const parsed = parseControlMessage(remoteClipboardSchema, data, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType, requestId);
          return;
        }
        await handleRemoteClipboard(ws, sessionId, parsed, requestType, requestId);
        break;
      }

      case 'dialogRespond': {
        const parsed = parseControlMessage(dialogRespondSchema, data, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType, requestId);
          return;
        }
        await handleDialogRespond(ws, sessionId, parsed, requestType, requestId);
        break;
      }

      case 'fileChooserSelect': {
        const parsed = parseControlMessage(fileChooserSelectSchema, data, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType, requestId);
          return;
        }
        await handleFileChooserSelect(ws, sessionId, page, parsed, requestType, requestId);
        break;
      }

      case 'setFormControl': {
        const parsed = parseControlMessage(setFormControlSchema, data, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType, requestId);
          return;
        }
        await handleSetFormControl(ws, sessionId, page, parsed, requestType, requestId);
        break;
      }

      case 'pageFind': {
        const parsed = parseControlMessage(pageFindSchema, data, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType, requestId);
          return;
        }
        await handlePageFind(ws, sessionId, page, parsed, requestType, requestId);
        break;
      }

      // ---- 文件注入、标签页、导航 ----
      case 'fileInjectInBrowser': {
        const parsed = parseControlMessage(fileInjectInBrowserSchema, data, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType, requestId);
          return;
        }
        await handleFileInjectInBrowser(ws, sessionId, parsed, requestType, requestId);
        break;
      }

      // ---- viewer：下载与保存 PDF ----
      case 'downloadList':
        await handleDownloadList(ws, sessionId, requestId);
        break;

      case 'downloadContent': {
        const parsed = parseControlMessage(downloadContentSchema, data, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType, requestId);
          return;
        }
        await handleDownloadContent(ws, sessionId, parsed, requestId);
        break;
      }

      case 'savePdf':
        await handleSavePdf(ws, sessionId, page, requestId);
        break;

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
        await handleTabAction(ws, sessionId, page, tabData, requestType, requestId);
        break;
      }

      case 'page.goto':
      case 'navigate': {
        const parsed = parseControlMessage(navigateMessageSchema, data, sessionId, eventType);
        if (!parsed) {
          sendInvalidResponse(ws, requestType, requestId);
          return;
        }
        await handleNavigate(ws, sessionId, page, parsed, requestType, requestId);
        break;
      }

      case 'goBack':
        await handleGoBack(ws, page, requestType, requestId);
        break;

      case 'goForward':
        await handleGoForward(ws, page, requestType, requestId);
        break;

      case 'reload':
        await handleReload(ws, page, requestType, requestId);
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

// 右键菜单（contextMenu）也走热路径：只校验用到的字段，失败就忽略
const RAW_MOUSE_TYPES = new Set(['mousemove', 'mousedown', 'mouseup', 'click', 'wheel', 'mousewheel', 'contextMenu']);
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

/** viewer 的请求关联 id：只认字符串和数字，其它类型当没带 */
function toRequestId(value: unknown): string | number | undefined {
  return typeof value === 'string' || typeof value === 'number' ? value : undefined;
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

function sendInvalidResponse(ws: WebSocket, requestType: string, requestId?: string | number): void {
  const data = { success: false, error: 'Invalid message' };
  if (requestId === undefined) {
    sendResponse(ws, requestType, data);
    return;
  }
  sendResponse(ws, requestType, data, requestId);
}

/**
 * 解析 viewer / SDK 的 updateClip：
 * - 四个字段齐全且合法 → 设置裁剪；
 * - 一个字段都没有（或 data 为 null）→ 取消裁剪；
 * - 只给一部分 → null，表示非法消息，不动配置。
 */
function parseClipUpdate(source: unknown): { clip: ClipRect | null } | null {
  if (source === null || source === undefined) return { clip: null };
  const partial = clipShapeInputSchema.safeParse(source);
  if (!partial.success) return null;
  const { x, y, width, height } = partial.data;
  const provided = [x, y, width, height].filter((value) => value !== undefined).length;
  if (provided === 0) return { clip: null };
  const full = clipShapeSchema.safeParse(partial.data);
  return full.success ? { clip: full.data } : null;
}

async function applyClipUpdate(
  ws: WebSocket,
  sessionId: string,
  requestType: string,
  requestId: string | number | undefined,
  source: unknown
): Promise<void> {
  const parsed = parseClipUpdate(source);
  if (!parsed) {
    logger.warn(`Ignoring invalid 'updateClip' message from session ${sessionId}`);
    sendInvalidResponse(ws, requestType, requestId);
    return;
  }
  const updated = browserService.updateSessionConfig(sessionId, { clip: parsed.clip });
  sendResponse(ws, requestType, { success: updated, clip: parsed.clip ?? undefined }, requestId);
}

async function applyConfigUpdate(
  ws: WebSocket,
  sessionId: string,
  requestType: string,
  requestId: string | number | undefined,
  source: unknown
): Promise<void> {
  const parsed = parseControlMessage(sessionConfigInputSchema, source, sessionId, 'updateConfig');
  if (!parsed) {
    sendInvalidResponse(ws, requestType, requestId);
    return;
  }
  const updated = browserService.updateSessionConfig(sessionId, parsed);
  sendResponse(
    ws,
    requestType,
    {
      success: updated,
      config: browserService.getSessionConfig(sessionId),
    },
    requestId
  );
}

/** 校准进行中时，每次 mousemove 之后看一眼页面里的光标有没有落到挑战点上 */
async function verifyCursorCalibration(
  ws: WebSocket,
  sessionId: string,
  page: Page,
  handled: boolean | undefined,
  mappedType: string
): Promise<void> {
  if (!handled || mappedType !== 'mouseMove') return;
  const calibration = await browserService.verifyRemoteCursorCalibration(sessionId, page);
  if (calibration.status === 'next') {
    sendNotification(ws, 'cursorCalibrationChallenge', {
      nonce: calibration.challenge.nonce,
      x: calibration.challenge.x,
      y: calibration.challenge.y,
      index: calibration.challenge.index,
      total: calibration.challenge.total,
      timeoutMs: Math.max(0, calibration.challenge.expiresAt - Date.now()),
    });
  } else if (calibration.status === 'completed') {
    sendNotification(ws, 'cursorCalibrationCompleted', { success: true });
  }
}

function sendTabList(ws: WebSocket, sessionId: string): void {
  void browserService
    .listBrowserTabs(sessionId)
    .then((tabs) => {
      safeSendWithCallback(ws, JSON.stringify({ type: 'tabList', tabs }), {}, (error) => {
        if (error) logger.error('Failed to send tabList:', error);
      });
    })
    .catch((error: unknown) => {
      logger.error(`Failed to list tabs for session ${sessionId}:`, error);
    });
}

function cleanupEventConnection(ws: WebSocket): void {
  const connectionInfo = activeEventConnections.get(ws);
  const sessionId = connectionInfo?.sessionId;
  let remainingForSession = 0;
  if (connectionInfo) {
    const { page, sessionId, listeners } = connectionInfo;
    logger.info(`Cleaning up '/events' connection for session ${sessionId}`);

    if (connectionInfo._clipboardPollInterval) {
      clearInterval(connectionInfo._clipboardPollInterval);
    }
    if (connectionInfo._activityInterval) {
      clearInterval(connectionInfo._activityInterval);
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

    if (listeners.tabSwitchedListener) {
      browserService.off('tabSwitched', listeners.tabSwitchedListener);
      logger.info(`Removed browserService 'tabSwitched' listener for ${sessionId}`);
    }

    if (listeners.cursorCalibrationFailedListener) {
      browserService.off('cursorCalibrationFailed', listeners.cursorCalibrationFailedListener);
    }

    if (listeners.tabListChangedListener) {
      browserService.off('tabListChanged', listeners.tabListChangedListener);
    }

    if (listeners.rawFocusHandler) {
      sessionFocusEmitter.off(`rawFocusEvent:${sessionId}`, listeners.rawFocusHandler);
      logger.info(`Removed rawFocusEvent listener for ${sessionId}`);
    }

    activeEventConnections.delete(ws);
    remainingForSession = countEventConnections(sessionId);
    logger.info(`'/events' connection removed for session ${sessionId}. Remaining: ${remainingForSession}`);
  } else {
    logger.warn('Cleanup called for a non-tracked WebSocket connection.');
  }
  if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
    ws.close(1000, 'Event cleanup complete');
  }
  if (sessionId && remainingForSession === 0) browserService.handleDisconnection(sessionId);
}

function countEventConnections(sessionId: string): number {
  let count = 0;
  for (const connection of activeEventConnections.values()) {
    if (connection.sessionId === sessionId) count += 1;
  }
  return count;
}

function closeSupersededEventConnections(currentWs: WebSocket, sessionId: string): void {
  for (const [oldWs, connection] of [...activeEventConnections]) {
    if (oldWs === currentWs || connection.sessionId !== sessionId) continue;
    logger.info(`Closing superseded '/events' connection for session ${sessionId}`);
    // 直接交给 cleanupEventConnection：它先摘监听器、清 interval，再从登记表里拿掉。
    // 先 delete 的话它查不到这条连接，监听器和活跃度 interval 就留下了（会话永远不空闲，回收不到）
    cleanupEventConnection(oldWs);
    if (oldWs.readyState === WebSocket.OPEN || oldWs.readyState === WebSocket.CONNECTING) {
      oldWs.close(1000, 'Superseded by newer viewer');
    }
  }
}

async function handlePageCloseOrCrash(
  ws: WebSocket,
  sessionId: string,
  reason: string,
  closingPage?: Page | null
): Promise<void> {
  logger.warn(`Page closed or crashed for session ${sessionId}. Reason: ${reason}. Closing '/events' socket.`);
  const connectionInfo = activeEventConnections.get(ws);
  const closedPage = closingPage ?? connectionInfo?.page ?? undefined;
  if (connectionInfo && reason === 'browser_closed') {
    const browser = browserService.getSessionBrowser(sessionId);
    const pages = browser?.isConnected() ? await browser.pages().catch(() => [] as Page[]) : [];
    const recoveredPage = pages.find(
      (candidate) => !candidate.isClosed() && !candidate.url().startsWith('devtools://')
    );
    if (recoveredPage && !recoveredPage.isClosed()) {
      const { listeners } = connectionInfo;
      if (closedPage && !closedPage.isClosed()) {
        if (listeners.pageCloseHandler) closedPage.off('close', listeners.pageCloseHandler);
        if (listeners.pageCrashHandler) closedPage.off('crash', listeners.pageCrashHandler);
        if (listeners.frameNavigatedHandler) closedPage.off('framenavigated', listeners.frameNavigatedHandler);
      }
      if (listeners.rawFocusHandler) {
        sessionFocusEmitter.off(`rawFocusEvent:${sessionId}`, listeners.rawFocusHandler);
      }

      connectionInfo.page = recoveredPage;
      if (listeners.pageCloseHandler) {
        const pageCloseHandler = listeners.pageCloseHandler;
        const pageCrashHandler = listeners.pageCrashHandler;
        const frameNavigatedHandler = listeners.frameNavigatedHandler;
        if (pageCrashHandler) recoveredPage.once('crash', pageCrashHandler);
        if (frameNavigatedHandler) recoveredPage.on('framenavigated', frameNavigatedHandler);
        if (pageCloseHandler) recoveredPage.once('close', pageCloseHandler);
      }
      const boundFocusHandler = handleRawFocusEvent.bind(null, recoveredPage, ws, sessionId) as () => void;
      sessionFocusEmitter.off(`rawFocusEvent:${sessionId}`, boundFocusHandler);
      sessionFocusEmitter.on(`rawFocusEvent:${sessionId}`, boundFocusHandler);
      connectionInfo.listeners.rawFocusHandler = boundFocusHandler;

      await injectFocusinScript(sessionId, recoveredPage);
      sendTabList(ws, sessionId);
      logger.info(`Recovered '/events' connection after active tab closed for session ${sessionId}`);
      return;
    }
  }
  sendSessionEndedMessage(ws, reason);
  cleanupEventConnection(ws);
}
