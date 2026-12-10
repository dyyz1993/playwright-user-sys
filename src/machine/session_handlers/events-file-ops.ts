import { WebSocket } from 'ws';
import fs from 'fs';
import path from 'path';
import { logger } from '@shared/utils/logger.js';
import { CONFIG } from '../config.js';
import { sendResponse, sendNotification } from './events-helpers.js';
import { isPathInsideRoots } from '../schemas/file.schema.js';
import { activeEventConnections } from './events-types.js';
import type {
  FileUploadChunkInput,
  FileUploadStartInput,
  FileInjectInBrowserInput,
} from '../schemas/ws-events.schema.js';
import { MAX_UPLOAD_SIZE } from '../schemas/ws-events.schema.js';
import { safeFileIdSchema } from '../schemas/file.schema.js';
import { isRemoteBrowserSession, sendRemoteFileUnsupported } from './remote-file-guard.js';

/** 每个上传文件已写入的字节数（key 是 machine 上的文件路径），用来卡住"声明很小、实际一直写"的上传 */
const receivedBytesByFile = new Map<string, number>();

/** 缩略图只给小图片用，超过这个大小直接拒绝，避免把大文件整个读进内存再转 base64 */
export const MAX_THUMBNAIL_SIZE = 5 * 1024 * 1024;

/** browseDir / getThumbnail 允许浏览的根目录：机器的临时目录和系统 /tmp（viewer 文件管理器从 /tmp 起步） */
function getAllowedBrowseRoots(): string[] {
  const roots: string[] = [];
  for (const root of ['/tmp', CONFIG.tempDir]) {
    try {
      // /tmp 在 macOS 上是软链接，和目标路径的 realpath 比较前要先解析根目录
      roots.push(fs.realpathSync.native(root));
    } catch {
      // 根目录不存在时无法浏览，跳过即可
    }
  }
  return roots;
}

export type BrowsePathResult =
  | { status: 'ok'; realPath: string; resolvedPath: string }
  // 字面上在允许范围内、但目标不存在（realpath 报 ENOENT）：调用方回原来的读目录错误
  | { status: 'missing'; resolvedPath: string }
  // 字面上就在范围外，或者 realpath 指向范围外 / 因权限等原因解析不了
  | { status: 'denied'; resolvedPath: string };

/**
 * 把客户端给的路径解析成"确定落在允许根目录内"的真实路径。
 * 先做字面包含性检查，再对真实路径（已解析软链接）复查一次，防止软链接逃逸。
 */
export async function resolveBrowsePath(requestedPath: string): Promise<BrowsePathResult> {
  const resolved = path.resolve(requestedPath);
  const roots = getAllowedBrowseRoots();
  if (roots.length === 0 || !isPathInsideRoots(resolved, roots)) {
    return { status: 'denied', resolvedPath: resolved };
  }
  let realPath: string;
  try {
    realPath = await fs.promises.realpath(resolved);
  } catch (error: unknown) {
    // 只有"目标不存在"才回退到字面路径；其它失败（权限、软链接成环等）一律当成拒绝
    if ((error as NodeJS.ErrnoException)?.code === 'ENOENT') {
      return { status: 'missing', resolvedPath: resolved };
    }
    return { status: 'denied', resolvedPath: resolved };
  }
  if (!isPathInsideRoots(realPath, roots)) {
    return { status: 'denied', resolvedPath: resolved };
  }
  return { status: 'ok', realPath, resolvedPath: resolved };
}

export async function handleFileUploadStart(
  ws: WebSocket,
  sessionId: string,
  data: FileUploadStartInput,
  requestType = 'fileUploadStart',
  requestId?: string | number
): Promise<void> {
  // 云端会话守卫：上传落的是机器端本机临时目录，远程浏览器用不到
  if (await isRemoteBrowserSession(sessionId)) {
    sendRemoteFileUnsupported(ws, requestType, requestId);
    return;
  }
  try {
    logger.info(`Starting file upload for session ${sessionId}: ${data.filename}`);

    const sessionTempDir = path.join(CONFIG.tempDir, sessionId);
    if (!fs.existsSync(sessionTempDir)) {
      fs.mkdirSync(sessionTempDir, { recursive: true });
    }

    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const fileName = uniqueSuffix + '-' + path.basename(data.filename);
    const filePath = path.join(sessionTempDir, fileName);

    const uploadState = {
      filePath: filePath,
      fileName: data.filename,
      totalChunks: data.totalChunks,
      receivedChunks: 0,
      fileSize: data.size,
    };

    receivedBytesByFile.set(filePath, 0);

    const connectionInfo = activeEventConnections.get(ws);
    if (connectionInfo) {
      if (!connectionInfo.config.uploadStates) {
        connectionInfo.config.uploadStates = {};
      }
      connectionInfo.config.uploadStates[fileName] = uploadState;
    }

    logger.info(`File upload started for session ${sessionId}: ${filePath}`);

    sendResponse(
      ws,
      requestType,
      {
        success: true,
        filepath: filePath,
        filename: data.filename,
        size: data.size,
      },
      requestId
    );
  } catch (error: unknown) {
    logger.error(`Failed to start file upload for session ${sessionId}:`, error);
    sendResponse(
      ws,
      requestType,
      {
        success: false,
        error: (error as Error).message,
      },
      requestId
    );
  }
}

export async function handleFileUploadChunk(
  ws: WebSocket,
  sessionId: string,
  data: FileUploadChunkInput,
  requestType = 'fileUploadChunk',
  requestId?: string | number
): Promise<void> {
  // 云端会话守卫：分片同样要落机器端本机临时目录
  if (await isRemoteBrowserSession(sessionId)) {
    sendRemoteFileUnsupported(ws, requestType, requestId);
    return;
  }
  try {
    logger.info(`Receiving file chunk ${data.chunkIndex} for session ${sessionId}`);

    const connectionInfo = activeEventConnections.get(ws);
    if (!connectionInfo) {
      throw new Error('Connection info not found');
    }

    const uploadStates = connectionInfo.config.uploadStates;
    if (!uploadStates) {
      throw new Error('No active file upload');
    }

    const fileName = Object.keys(uploadStates)[0];
    if (!fileName) {
      throw new Error('No active file upload');
    }

    const uploadState = uploadStates[fileName];

    // 分片必须按顺序到达：下标越界或乱序都会让文件内容错位
    if (data.chunkIndex !== uploadState.receivedChunks || data.chunkIndex >= uploadState.totalChunks) {
      throw new Error(
        `chunkIndex ${data.chunkIndex} out of range (expected ${uploadState.receivedChunks} of ${uploadState.totalChunks})`
      );
    }

    const chunkBuffer = Buffer.from(data.chunk, 'base64');
    // 累计写入不能超过声明的大小，否则 isLast 一直不发就能无限写盘
    const receivedBytes = (receivedBytesByFile.get(uploadState.filePath) ?? 0) + chunkBuffer.length;
    receivedBytesByFile.set(uploadState.filePath, receivedBytes);
    if (receivedBytes > Math.min(uploadState.fileSize, MAX_UPLOAD_SIZE)) {
      delete uploadStates[fileName];
      receivedBytesByFile.delete(uploadState.filePath);
      throw new Error('Upload exceeds declared file size');
    }
    try {
      fs.appendFileSync(uploadState.filePath, chunkBuffer);
    } catch (writeError: unknown) {
      logger.error('Failed to append file chunk', { error: writeError, filepath: uploadState.filePath });
      throw writeError;
    }

    uploadState.receivedChunks++;

    logger.info(`Received chunk ${data.chunkIndex + 1}/${uploadState.totalChunks} for session ${sessionId}`);

    if (data.isLast) {
      delete uploadStates[fileName];
      receivedBytesByFile.delete(uploadState.filePath);
      logger.info(`File upload completed for session ${sessionId}: ${uploadState.filePath}`);
    }

    sendResponse(
      ws,
      requestType,
      {
        success: true,
        chunkIndex: data.chunkIndex,
      },
      requestId
    );
  } catch (error: unknown) {
    logger.error(`Failed to handle file chunk for session ${sessionId}:`, error);
    sendResponse(
      ws,
      requestType,
      {
        success: false,
        error: (error as Error).message,
      },
      requestId
    );
  }
}

export async function handleFileList(ws: WebSocket, sessionId: string, requestType: string): Promise<void> {
  try {
    const tempDir = path.join(CONFIG.tempDir, sessionId);
    const files: Array<{
      name: string;
      size: number;
      type: string;
      lastModified: string;
      machineFilePath: string;
    }> = [];
    try {
      const entries = await fs.promises.readdir(tempDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory() || entry.isSymbolicLink()) continue;
        const filePath = path.join(tempDir, entry.name);
        try {
          const stat = await fs.promises.stat(filePath);
          const ext = path.extname(entry.name).toLowerCase();
          const isImage = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'].includes(ext);
          var displayName = entry.name.replace(/^\d+-[a-f0-9]+-/, '');
          files.push({
            name: displayName,
            size: stat.size,
            type: isImage ? 'image' : 'file',
            lastModified: stat.mtime.toISOString(),
            machineFilePath: filePath,
          });
        } catch (e: unknown) {
          logger.debug('Failed to stat file for file list:', (e as Error)?.message);
        }
      }
    } catch (e: unknown) {
      logger.debug('Failed to read temp dir for file list:', (e as Error)?.message);
    }
    files.sort((a, b) => new Date(b.lastModified).getTime() - new Date(a.lastModified).getTime());
    sendResponse(ws, requestType, { success: true, files });
  } catch (err: unknown) {
    logger.error('Failed to list files:', err);
    sendResponse(ws, requestType, { success: false, files: [], error: String(err) });
  }
}

export async function handleBrowseDir(ws: WebSocket, requestedPath: string, requestType: string): Promise<void> {
  const browsePath = await resolveBrowsePath(requestedPath);

  if (browsePath.status === 'denied') {
    sendResponse(ws, requestType, { success: false, error: 'Access denied: path not allowed' });
    return;
  }
  // 对客户端始终回字面路径（/tmp/x 而不是 /private/tmp/x），目录项也从字面路径拼出来
  const resolvedPath = browsePath.resolvedPath;
  try {
    const entries = await fs.promises.readdir(resolvedPath, { withFileTypes: true });
    const items = await Promise.all(
      entries.map(async (entry) => {
        const fullPath = path.join(resolvedPath, entry.name);
        try {
          const stat = await fs.promises.stat(fullPath);
          const ext = entry.name.split('.').pop()?.toLowerCase() || '';
          const isImage = ['jpg', 'jpeg', 'png', 'gif', 'webp', 'bmp', 'svg', 'ico', 'avif'].includes(ext);
          return {
            name: entry.name,
            path: fullPath,
            isDirectory: entry.isDirectory(),
            isFile: entry.isFile(),
            size: stat.size,
            lastModified: stat.mtimeMs,
            ext,
            isImage,
          };
        } catch {
          return null;
        }
      })
    );

    const validItems = items.filter((item) => item !== null);

    validItems.sort((a, b) => {
      if (a.isDirectory && !b.isDirectory) return -1;
      if (!a.isDirectory && b.isDirectory) return 1;
      return a.name.localeCompare(b.name);
    });

    sendResponse(ws, requestType, {
      success: true,
      path: resolvedPath,
      parentPath: path.dirname(resolvedPath),
      items: validItems,
    });
  } catch (err: unknown) {
    sendResponse(ws, requestType, {
      success: false,
      error: (err as Error).message,
      path: resolvedPath,
    });
  }
}

export async function handleGetThumbnail(ws: WebSocket, requestedPath: string, requestType: string): Promise<void> {
  const browsePath = await resolveBrowsePath(requestedPath);

  if (browsePath.status !== 'ok') {
    sendResponse(ws, requestType, { success: false, error: 'Access denied' });
    return;
  }
  const realPath = browsePath.realPath;

  try {
    const stat = await fs.promises.stat(realPath);
    if (!stat.isFile()) {
      sendResponse(ws, requestType, { success: false, error: 'Not a file' });
      return;
    }
    if (stat.size > MAX_THUMBNAIL_SIZE) {
      sendResponse(ws, requestType, { success: false, error: 'File too large for thumbnail' });
      return;
    }

    const fileBuffer = await fs.promises.readFile(realPath);
    const ext = realPath.split('.').pop()?.toLowerCase() || 'png';
    const mimeType =
      (
        {
          jpg: 'image/jpeg',
          jpeg: 'image/jpeg',
          png: 'image/png',
          gif: 'image/gif',
          webp: 'image/webp',
          bmp: 'image/bmp',
          svg: 'image/svg+xml',
          ico: 'image/x-icon',
          avif: 'image/avif',
        } as Record<string, string>
      )[ext] || 'image/png';

    const base64 = fileBuffer.toString('base64');

    sendResponse(ws, requestType, {
      success: true,
      dataUrl: `data:${mimeType};base64,${base64}`,
      size: stat.size,
      name: realPath.split('/').pop(),
    });
  } catch (err: unknown) {
    sendResponse(ws, requestType, { success: false, error: (err as Error).message });
  }
}

export async function handleFileInjectInBrowser(
  ws: WebSocket,
  sessionId: string,
  data: FileInjectInBrowserInput,
  requestType = 'fileInjectInBrowser',
  requestId?: string | number
): Promise<void> {
  // 云端会话守卫：注入的文件在机器端本机磁盘上，远程浏览器读不到
  if (await isRemoteBrowserSession(sessionId)) {
    sendRemoteFileUnsupported(ws, requestType, requestId);
    return;
  }
  try {
    const { browserInjectService } = await import('../services/browser-inject.service.js');
    const result = await browserInjectService.injectFile({
      sessionId,
      filePath: data.filepath,
      selector: data.selector,
      frameSelector: data.frameSelector,
    });
    sendResponse(ws, requestType, result, requestId);
  } catch (error: unknown) {
    logger.error(`WebSocket 文件注入失败 (session: ${sessionId}):`, error);
    sendResponse(ws, requestType, { success: false, error: (error as Error).message }, requestId);
  }
}

export async function handleInjectFile(
  ws: WebSocket,
  sessionId: string,
  fileId: unknown,
  selector: unknown,
  page: import('puppeteer-core').Page
): Promise<void> {
  // 云端会话守卫：injectFile 的 fileId 指向机器端本机临时目录里的文件
  if (await isRemoteBrowserSession(sessionId)) {
    sendNotification(ws, 'injectResult', { success: false, error: '云端会话暂不支持本机文件上传/下载' });
    return;
  }
  if (!fileId) {
    return;
  }
  // 分发器已经校验过，这里是纵深防御：fileId 会被拼进 tempDir 路径，不能带路径分隔符
  const fileIdResult = safeFileIdSchema.safeParse(fileId);
  if (!fileIdResult.success) {
    logger.warn(`Rejected injectFile with unsafe fileId (session: ${sessionId})`);
    sendNotification(ws, 'injectResult', { success: false, error: 'Invalid fileId' });
    return;
  }
  const safeSelector = typeof selector === 'string' && selector.length <= 2048 ? selector : 'input[type="file"]';

  try {
    const tempDir = path.join(CONFIG.tempDir, sessionId);
    const filePath = path.join(tempDir, fileIdResult.data);
    const exists = await fs.promises
      .access(filePath)
      .then(function () {
        return true;
      })
      .catch(function () {
        return false;
      });
    if (!exists) {
      sendNotification(ws, 'injectResult', { success: false, error: 'File not found' });
      return;
    }
    const inputEl = await page.$(safeSelector);
    if (!inputEl) {
      sendNotification(ws, 'injectResult', { success: false, error: 'No file input found' });
      return;
    }
    await (inputEl as unknown as import('puppeteer-core').ElementHandle<HTMLInputElement>).uploadFile(filePath);
    sendNotification(ws, 'injectResult', { success: true });
  } catch (err: unknown) {
    sendNotification(ws, 'injectResult', { success: false, error: (err as Error).message });
  }
}
