import type { WebSocket } from 'ws';
import type { FileChooser, Page } from 'puppeteer-core';
import { activeEventConnections } from './events-types.js';
import { sendNotification, sendResponse } from './events-helpers.js';
import { logger } from '@shared/utils/logger.js';
import { isRemoteBrowserSession, sendRemoteFileUnsupported } from './remote-file-guard.js';

export function notifyFileChooser(sessionId: string, event: { backendNodeId: number; mode: string }): void {
  for (const [ws, connection] of activeEventConnections) {
    if (connection.sessionId !== sessionId || ws.readyState !== ws.OPEN) continue;
    sendNotification(ws, 'filechooser', {
      backendNodeId: event.backendNodeId,
      multiple: event.mode === 'selectMultiple',
      mode: event.mode,
    });
  }
}

const activeFileChoosers = new WeakMap<Page, FileChooser>();
const observedPages = new WeakSet<Page>();
const navigationObservers = new WeakSet<Page>();

export async function observeRemoteFileChooser(
  sessionId: string,
  page: Page,
  options: { force?: boolean } = {}
): Promise<void> {
  if (!options.force && observedPages.has(page)) return;
  observedPages.add(page);
  logger.info(`Starting remote file chooser observer for session ${sessionId}`);

  const primaryClient = (
    page as unknown as {
      _client?: () => { send: (_command: string, _data: Record<string, unknown>) => Promise<unknown> };
    }
  )._client;
  if (primaryClient) {
    await primaryClient
      .call(page)
      .send('Page.setInterceptFileChooserDialog', { enabled: true })
      .catch((error: unknown) => {
        logger.warn(`Failed to re-enable remote file chooser interception for session ${sessionId}`, error);
      });
  }

  if (!navigationObservers.has(page)) {
    navigationObservers.add(page);
    page.on('framenavigated', (frame) => {
      if (frame !== page.mainFrame() || frame.url() === 'about:blank') return;
      setTimeout(() => observeRemoteFileChooser(sessionId, page, { force: true }), 0);
    });
  }

  void page
    .waitForFileChooser({ timeout: 2_147_483_647 })
    .then((fileChooser) => {
      observedPages.delete(page);
      activeFileChoosers.set(page, fileChooser);
      logger.info(`Remote file chooser captured for session ${sessionId}`);
      notifyFileChooser(sessionId, {
        backendNodeId: 0,
        mode: fileChooser.isMultiple() ? 'selectMultiple' : 'selectSingle',
      });
    })
    .catch((error: unknown) => {
      observedPages.delete(page);
      logger.warn('Remote file chooser observer stopped', {
        sessionId,
        error: (error as Error).message,
      });
    });
}

async function setFileInputFiles(
  page: Page,
  files: string[],
  selector?: string,
  backendNodeId?: number
): Promise<void> {
  if (backendNodeId) {
    const cdpSession = await page.createCDPSession();
    try {
      await cdpSession.send('DOM.setFileInputFiles', { files, backendNodeId });
      return;
    } finally {
      await cdpSession.detach().catch(() => {
        // 文件已设置完，分离 CDP 会话失败不影响结果
      });
    }
  }

  const input = await page.waitForSelector(selector || 'input[type="file"]', {
    timeout: 3000,
    hidden: true,
  });
  if (!input) throw new Error('找不到远端文件输入元素');
  await (input as import('puppeteer-core').ElementHandle<HTMLInputElement>).uploadFile(...files);
}

async function acceptRemoteFileChooser(page: Page, files: string[]): Promise<boolean> {
  const fileChooser = activeFileChoosers.get(page);
  if (!fileChooser) return false;
  activeFileChoosers.delete(page);
  await fileChooser.accept(files);
  return true;
}

async function dispatchFileInputChange(page: Page, selector: string): Promise<void> {
  await page.evaluate((targetSelector) => {
    const input = document.querySelector(targetSelector) as HTMLInputElement | null;
    if (!input || input.type !== 'file') return;
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, selector);
}

export async function handleFileChooserSelect(
  ws: WebSocket,
  _sessionId: string,
  page: Page,
  data: { filePaths?: string[]; selector?: string; backendNodeId?: number },
  requestType: string,
  requestId?: string | number
): Promise<void> {
  // 云端会话守卫：filePaths 是机器端本机路径，远程浏览器的 DOM.setFileInputFiles 拿不到这些文件
  if (await isRemoteBrowserSession(_sessionId)) {
    sendRemoteFileUnsupported(ws, requestType, requestId);
    return;
  }
  const files = Array.isArray(data.filePaths) ? data.filePaths.filter(Boolean) : [];
  try {
    if (!files.length) throw new Error('No files selected');
    const selector = data.selector || 'input[type="file"]';
    const acceptedChooser = await acceptRemoteFileChooser(page, files);
    if (!acceptedChooser) {
      await setFileInputFiles(page, files, data.selector, data.backendNodeId);
    }
    await dispatchFileInputChange(page, selector);
    observeRemoteFileChooser(_sessionId, page);
    sendResponse(ws, requestType, { success: true, count: files.length }, requestId);
  } catch (error: unknown) {
    sendResponse(ws, requestType, { success: false, error: (error as Error).message }, requestId);
  }
}

export async function handleSetFormControl(
  ws: WebSocket,
  sessionId: string,
  page: Page,
  data: { selector?: string; value?: string },
  requestType: string,
  requestId?: string | number
): Promise<void> {
  try {
    if (!data.selector || !data.value) throw new Error('selector and value are required');
    const result = await page.evaluate(
      ({ selector, value }) => {
        const element = document.querySelector(selector) as (HTMLSelectElement | HTMLInputElement) | null;
        if (!element) return { success: false, error: 'Remote control not found' };
        if (element instanceof HTMLSelectElement) {
          const option = Array.from(element.options).find((item) => item.value === value || item.label === value);
          if (!option) return { success: false, error: 'Option not found' };
          element.value = option.value;
          element.dispatchEvent(new Event('input', { bubbles: true }));
          element.dispatchEvent(new Event('change', { bubbles: true }));
          return { success: true, value: option.value, label: option.label };
        }
        if (element instanceof HTMLInputElement && element.type === 'color') {
          if (!/^#[0-9a-f]{6}$/i.test(value)) return { success: false, error: 'Invalid color' };
          element.value = value;
          element.dispatchEvent(new Event('input', { bubbles: true }));
          element.dispatchEvent(new Event('change', { bubbles: true }));
          return { success: true, value: element.value };
        }
        return { success: false, error: 'Unsupported control type' };
      },
      { selector: data.selector, value: data.value }
    );
    if (!result.success) throw new Error(result.error);
    sendResponse(ws, requestType, result, requestId);
  } catch (error: unknown) {
    logger.warn('Failed to set remote form control', { sessionId, error: (error as Error).message });
    sendResponse(ws, requestType, { success: false, error: (error as Error).message }, requestId);
  }
}
