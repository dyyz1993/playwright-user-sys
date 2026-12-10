import fs from 'fs';
import path from 'path';
import type { WebSocket } from 'ws';
import { logger } from '@shared/utils/logger.js';
import { CONFIG } from '../config.js';
import { sendNotification, sendResponse } from './events-helpers.js';
import { activeEventConnections } from './events-types.js';
import {
  isRemoteBrowserSession,
  sendRemoteFileUnsupported,
  REMOTE_FILE_UNSUPPORTED_MESSAGE,
} from './remote-file-guard.js';

export interface RemoteDownload {
  id: string;
  filename: string;
  url: string;
  state: 'inProgress' | 'completed' | 'canceled';
  receivedBytes: number;
  totalBytes: number;
  startedAt: string;
  updatedAt: string;
  filePath?: string;
}

interface DownloadEvent {
  guid: string;
  url?: string;
  suggestedFilename?: string;
  state?: string;
  receivedBytes?: number;
  totalBytes?: number;
}

const sessionDownloads = new Map<string, Map<string, RemoteDownload>>();

function notifySession(sessionId: string, download: RemoteDownload): void {
  for (const [socket, connection] of activeEventConnections) {
    if (connection.sessionId !== sessionId || socket.readyState !== socket.OPEN) continue;
    sendNotification(socket, 'downloadUpdated', { download });
  }
}

function normalizeDownload(download: RemoteDownload): RemoteDownload {
  if (download.state === 'inProgress' && download.filePath) {
    try {
      const stat = fs.statSync(download.filePath);
      download.receivedBytes = stat.size;
      if (download.totalBytes > 0 && stat.size >= download.totalBytes) {
        download.state = 'completed';
      }
    } catch {
      // The GUID file can appear slightly after downloadWillBegin.
    }
  }
  download.updatedAt = new Date().toISOString();
  return download;
}

export async function setupSessionDownloads(
  browser: { target(): { createCDPSession(): Promise<unknown> }; defaultBrowserContext?: () => unknown },
  sessionId: string
): Promise<void> {
  const downloads = new Map<string, RemoteDownload>();
  sessionDownloads.set(sessionId, downloads);

  const downloadDir = path.resolve(CONFIG.tempDir, sessionId, 'downloads');
  fs.mkdirSync(downloadDir, { recursive: true });
  const behavior = { policy: 'allowAndName' as const, behavior: 'allowAndName' as const, downloadPath: downloadDir };

  const context = browser.defaultBrowserContext?.() as
    { setDownloadBehavior(input: typeof behavior): Promise<void> } | undefined;
  await context?.setDownloadBehavior(behavior).catch((error: unknown) => {
    logger.warn(`Failed to set context download behavior (${sessionId}):`, error);
  });

  const browserCdp = (await browser.target().createCDPSession()) as {
    on(event: string, handler: (payload: DownloadEvent) => void): void;
    send(command: string, input?: Record<string, unknown>): Promise<unknown>;
    close(): Promise<void>;
  };
  await browserCdp.send('Browser.setDownloadBehavior', {
    behavior: 'allowAndName',
    downloadPath: downloadDir,
    eventsEnabled: true,
  });

  browserCdp.on('Browser.downloadWillBegin', (event) => {
    const download: RemoteDownload = {
      id: event.guid,
      filename: event.suggestedFilename || 'download',
      url: event.url || '',
      state: 'inProgress',
      receivedBytes: 0,
      totalBytes: 0,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      filePath: path.join(downloadDir, event.guid),
    };
    downloads.set(download.id, download);
    notifySession(sessionId, download);
  });

  browserCdp.on('Browser.downloadProgress', (event) => {
    const download = downloads.get(event.guid);
    if (!download) return;
    download.state = event.state === 'completed' || event.state === 'canceled' ? event.state : 'inProgress';
    download.totalBytes = event.totalBytes || download.totalBytes;
    normalizeDownload(download);
    notifySession(sessionId, download);
  });
}

export function removeSessionDownloads(sessionId: string): void {
  sessionDownloads.delete(sessionId);
}

export function getSessionDownload(sessionId: string, downloadId: string): RemoteDownload | undefined {
  const download = sessionDownloads.get(sessionId)?.get(downloadId);
  if (!download) return undefined;
  return normalizeDownload({ ...download });
}

export async function handleDownloadList(ws: WebSocket, sessionId: string, requestId?: string | number): Promise<void> {
  // 云端会话守卫：远程浏览器的下载落在云上，机器端没有下载管理
  if (await isRemoteBrowserSession(sessionId)) {
    sendRemoteFileUnsupported(ws, 'downloadList', requestId);
    return;
  }
  const downloads = [...(sessionDownloads.get(sessionId)?.values() ?? [])].map(normalizeDownload);
  downloads.sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  sendResponse(ws, 'downloadList', { success: true, downloads }, requestId);
}

export async function handleDownloadContent(
  ws: WebSocket,
  sessionId: string,
  data: { downloadId?: string; offset?: number; length?: number },
  requestId?: string | number
): Promise<void> {
  // 云端会话守卫：下载内容同样在云上，机器端没有可读的本地文件
  if (await isRemoteBrowserSession(sessionId)) {
    sendRemoteFileUnsupported(ws, 'downloadContent', requestId);
    return;
  }
  try {
    const download = getSessionDownload(sessionId, String(data.downloadId || ''));
    if (!download?.filePath || download.state !== 'completed') throw new Error('下载未完成或不存在');

    const filePath = path.resolve(download.filePath);
    const downloadDir = path.resolve(CONFIG.tempDir, sessionId, 'downloads');
    if (!filePath.startsWith(downloadDir + path.sep)) throw new Error('非法下载路径');

    const stat = await fs.promises.stat(filePath);
    const offset = Number(data.offset) || 0;
    const length = Math.min(Math.max(Number(data.length) || 256 * 1024, 1), 1024 * 1024);
    const handle = await fs.promises.open(filePath, 'r');
    try {
      const buffer = Buffer.alloc(Math.min(length, Math.max(0, stat.size - offset)));
      const read = await handle.read(buffer, 0, buffer.length, offset);
      sendResponse(
        ws,
        'downloadContent',
        {
          success: true,
          download,
          offset,
          total: stat.size,
          data: buffer.subarray(0, read.bytesRead).toString('base64'),
          isLast: offset + read.bytesRead >= stat.size,
        },
        requestId
      );
    } finally {
      await handle.close();
    }
  } catch (error: unknown) {
    sendResponse(ws, 'downloadContent', { success: false, error: (error as Error).message }, requestId);
  }
}

export async function handleSavePdf(
  ws: WebSocket,
  sessionId: string,
  page: {
    pdf(options: Record<string, unknown>): Promise<Uint8Array | Buffer>;
    emulateMediaType?(mediaType: 'screen' | 'print'): Promise<void>;
  },
  requestId?: string | number
): Promise<void> {
  // 云端会话守卫：savePdf 把 PDF 写到机器端本机磁盘，远程会话的下载管理没初始化
  if (await isRemoteBrowserSession(sessionId)) {
    sendResponse(ws, 'savePdf', { success: false, error: REMOTE_FILE_UNSUPPORTED_MESSAGE }, requestId);
    return;
  }
  try {
    const downloads = sessionDownloads.get(sessionId);
    if (!downloads) throw new Error('下载管理未初始化');
    const filename = `remote-${new Date().toISOString().replace(/[:.]/g, '-')}.pdf`;
    const filePath = path.resolve(CONFIG.tempDir, sessionId, 'downloads', filename);
    await page.emulateMediaType?.('screen');
    await page.pdf({ path: filePath, printBackground: true });
    const stat = await fs.promises.stat(filePath);
    const download: RemoteDownload = {
      id: `pdf-${Date.now()}`,
      filename,
      url: 'remote://save-pdf',
      state: 'completed',
      receivedBytes: stat.size,
      totalBytes: stat.size,
      startedAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      filePath,
    };
    downloads.set(download.id, download);
    notifySession(sessionId, download);
    sendResponse(ws, 'savePdf', { success: true, download }, requestId);
  } catch (error: unknown) {
    sendResponse(ws, 'savePdf', { success: false, error: (error as Error).message }, requestId);
  }
}
