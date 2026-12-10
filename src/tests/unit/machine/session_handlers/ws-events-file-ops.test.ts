import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

vi.mock('../../../../machine/browser.service.js', () => ({
  // 文件操作守卫经 getSession 判断会话是否远程；undefined = 非远程，走原路径
  browserService: { getSession: () => undefined },
}));

vi.mock('../../../../machine/session_handlers/events-helpers.js', () => ({
  sendNotification: vi.fn(),
  sendConfigSync: vi.fn(),
  sendResponse: vi.fn(),
  sendSessionEndedMessage: vi.fn(),
}));

vi.mock('../../../../machine/services/browser-inject.service.js', () => ({
  browserInjectService: { injectFile: vi.fn() },
}));

import {
  handleInjectFile,
  handleBrowseDir,
  handleGetThumbnail,
  handleFileUploadStart,
  handleFileUploadChunk,
  MAX_THUMBNAIL_SIZE,
} from '../../../../machine/session_handlers/events-file-ops.js';
import { sendResponse, sendNotification } from '../../../../machine/session_handlers/events-helpers.js';
import { activeEventConnections } from '../../../../machine/session_handlers/events-types.js';
import { CONFIG } from '../../../../machine/config.js';

const mockedSendResponse = vi.mocked(sendResponse);
const mockedSendNotification = vi.mocked(sendNotification);
const SESSION_ID = 'file-ops-session';
const SESSION_DIR = path.join(CONFIG.tempDir, SESSION_ID);

let workDir: string;
let ws: { readyState: number; close: () => void };

beforeEach(() => {
  vi.clearAllMocks();
  ws = { readyState: 1, close: vi.fn() };
  workDir = fs.mkdtempSync(path.join(os.tmpdir(), 'ws-file-ops-'));
});

afterEach(() => {
  fs.rmSync(workDir, { recursive: true, force: true });
  // 每个用例从干净的 session 目录开始，避免上一个用例留下的文件干扰断言
  fs.rmSync(SESSION_DIR, { recursive: true, force: true });
});

/** 在 CONFIG.tempDir 下建一个干净的 session 目录 */
function makeSessionDir(): string {
  fs.rmSync(SESSION_DIR, { recursive: true, force: true });
  fs.mkdirSync(SESSION_DIR, { recursive: true });
  return SESSION_DIR;
}

describe('handleInjectFile - fileId 路径穿越', () => {
  it('fileId 为 ../../etc/passwd 时不进入 uploadFile', async () => {
    fs.writeFileSync(path.join(workDir, 'victim.txt'), 'secret');
    const uploadFile = vi.fn(async () => {});
    const page = { $: vi.fn(async () => ({ uploadFile })) };

    await handleInjectFile(ws as never, SESSION_ID, '../../etc/passwd', 'input[type="file"]', page as never);

    expect(page.$).not.toHaveBeenCalled();
    expect(uploadFile).not.toHaveBeenCalled();
    expect(mockedSendNotification).toHaveBeenCalledWith(ws, 'injectResult', {
      success: false,
      error: 'Invalid fileId',
    });
  });

  it('fileId 为 .. 或 . 时同样拒绝', async () => {
    const page = { $: vi.fn(async () => null) };
    await handleInjectFile(ws as never, SESSION_ID, '..', undefined, page as never);
    await handleInjectFile(ws as never, SESSION_ID, '.', undefined, page as never);
    expect(page.$).not.toHaveBeenCalled();
  });

  it('合法 fileId 且文件存在时会进入 uploadFile', async () => {
    const sessionDir = makeSessionDir();
    fs.writeFileSync(path.join(sessionDir, 'ok.txt'), 'hello');
    const uploadFile = vi.fn(async () => {});
    const page = { $: vi.fn(async () => ({ uploadFile })) };

    await handleInjectFile(ws as never, SESSION_ID, 'ok.txt', 'input[type="file"]', page as never);

    expect(uploadFile).toHaveBeenCalledWith(path.join(sessionDir, 'ok.txt'));
    expect(mockedSendNotification).toHaveBeenCalledWith(ws, 'injectResult', { success: true });
  });
});

describe('分片上传 - 下标与大小自洽', () => {
  beforeEach(() => {
    activeEventConnections.set(ws as never, { page: {} as never, sessionId: SESSION_ID, config: {}, listeners: {} });
  });

  afterEach(() => {
    activeEventConnections.delete(ws as never);
  });

  const chunk = (chunkIndex: number, text: string, isLast = false) => ({
    chunkIndex,
    chunk: Buffer.from(text).toString('base64'),
    isLast,
  });

  /** 这次上传在 machine 上的文件路径（fileUploadStart 响应里带回来） */
  const uploadedPath = () => mockedSendResponse.mock.calls[0][2].filepath as string;

  it('乱序的分片被拒绝，内容不会写错位', async () => {
    await handleFileUploadStart(ws as never, SESSION_ID, { filename: 'parts.bin', size: 6, totalChunks: 3 });
    await handleFileUploadChunk(ws as never, SESSION_ID, chunk(0, 'aa'));
    await handleFileUploadChunk(ws as never, SESSION_ID, chunk(2, 'zz'));

    expect(fs.readFileSync(uploadedPath(), 'utf8')).toBe('aa');
    // 第 4 个参数是请求关联 id：直接调处理器、没带 requestId 时为 undefined
    expect(mockedSendResponse).toHaveBeenLastCalledWith(
      ws,
      'fileUploadChunk',
      expect.objectContaining({ success: false, error: expect.stringContaining('out of range') }),
      undefined
    );
  });

  it('下标超出 totalChunks 的分片被拒绝', async () => {
    await handleFileUploadStart(ws as never, SESSION_ID, { filename: 'parts.bin', size: 2, totalChunks: 2 });
    await handleFileUploadChunk(ws as never, SESSION_ID, chunk(0, 'a'));
    await handleFileUploadChunk(ws as never, SESSION_ID, chunk(1, 'b'));
    await handleFileUploadChunk(ws as never, SESSION_ID, chunk(2, 'c'));

    expect(fs.readFileSync(uploadedPath(), 'utf8')).toBe('ab');
    // 第 4 个参数是请求关联 id：直接调处理器、没带 requestId 时为 undefined
    expect(mockedSendResponse).toHaveBeenLastCalledWith(
      ws,
      'fileUploadChunk',
      expect.objectContaining({ success: false, error: expect.stringContaining('out of range') }),
      undefined
    );
  });

  it('累计写入超过声明大小时被拒绝并结束这次上传', async () => {
    await handleFileUploadStart(ws as never, SESSION_ID, { filename: 'small.bin', size: 2, totalChunks: 1 });
    await handleFileUploadChunk(ws as never, SESSION_ID, chunk(0, 'aaa'));

    expect(mockedSendResponse).toHaveBeenLastCalledWith(
      ws,
      'fileUploadChunk',
      expect.objectContaining({ success: false, error: 'Upload exceeds declared file size' }),
      undefined
    );
    // 上传状态已清掉，后续分片直接报没有进行中的上传
    await handleFileUploadChunk(ws as never, SESSION_ID, chunk(1, 'a'));
    expect(mockedSendResponse).toHaveBeenLastCalledWith(
      ws,
      'fileUploadChunk',
      expect.objectContaining({ success: false, error: 'No active file upload' }),
      undefined
    );
  });

  it('按顺序发完的分片正常落盘', async () => {
    await handleFileUploadStart(ws as never, SESSION_ID, { filename: 'ok.bin', size: 6, totalChunks: 3 });
    await handleFileUploadChunk(ws as never, SESSION_ID, chunk(0, 'aa'));
    await handleFileUploadChunk(ws as never, SESSION_ID, chunk(1, 'bb'));
    await handleFileUploadChunk(ws as never, SESSION_ID, chunk(2, 'cc', true));

    expect(fs.readFileSync(uploadedPath(), 'utf8')).toBe('aabbcc');
    expect(mockedSendResponse).toHaveBeenLastCalledWith(
      ws,
      'fileUploadChunk',
      expect.objectContaining({ success: true, chunkIndex: 2 }),
      undefined
    );
  });
});

describe('handleBrowseDir - 路径限制', () => {
  it('path 为 /tmp/../etc 时被拒绝', async () => {
    await handleBrowseDir(ws as never, '/tmp/../etc', 'browseDir');
    expect(mockedSendResponse).toHaveBeenCalledWith(ws, 'browseDir', {
      success: false,
      error: 'Access denied: path not allowed',
    });
  });

  it('path 是 tempDir 的同前缀兄弟目录时被拒绝（旧的 startsWith 会放行）', async () => {
    const sibling = fs.mkdtempSync(`${CONFIG.tempDir}-ws-file-ops-`);
    try {
      fs.writeFileSync(path.join(sibling, 'secret.txt'), 'secret');
      await handleBrowseDir(ws as never, sibling, 'browseDir');
      const response = mockedSendResponse.mock.calls[0][2];
      expect(response.success).toBe(false);
      expect(JSON.stringify(response)).not.toContain('secret.txt');
    } finally {
      fs.rmSync(sibling, { recursive: true, force: true });
    }
  });

  it('path 为 /etc 时被拒绝', async () => {
    await handleBrowseDir(ws as never, '/etc', 'browseDir');
    expect(mockedSendResponse).toHaveBeenCalledWith(ws, 'browseDir', {
      success: false,
      error: 'Access denied: path not allowed',
    });
  });

  it('软链接指向范围外的目录：被拒绝，不列出目标内容', async () => {
    const sessionDir = makeSessionDir();
    const link = path.join(sessionDir, 'escape');
    fs.symlinkSync('/etc', link);
    // 软链接本身在允许范围内，但 realpath 指向范围外

    await handleBrowseDir(ws as never, link, 'browseDir');
    const response = mockedSendResponse.mock.calls[0][2];
    expect(response.success).toBe(false);
    expect(JSON.stringify(response)).not.toContain('hosts');
  });

  it('session 目录里指向范围外的软链接文件会被列出（只是目录项），但读不到内容', async () => {
    const sessionDir = makeSessionDir();
    fs.symlinkSync('/etc/hosts', path.join(sessionDir, 'leak.png'));

    await handleBrowseDir(ws as never, sessionDir, 'browseDir');
    expect(mockedSendResponse.mock.calls[0][2].success).toBe(true);

    await handleGetThumbnail(ws as never, path.join(sessionDir, 'leak.png'), 'getThumbnail');
    expect(mockedSendResponse).toHaveBeenLastCalledWith(ws, 'getThumbnail', { success: false, error: 'Access denied' });
  });

  it('允许范围：tempDir 下的 session 目录可以浏览', async () => {
    const sessionDir = makeSessionDir();
    fs.writeFileSync(path.join(sessionDir, 'a.txt'), 'a');
    await handleBrowseDir(ws as never, sessionDir, 'browseDir');
    expect(mockedSendResponse).toHaveBeenCalledWith(
      ws,
      'browseDir',
      expect.objectContaining({ success: true, path: path.resolve(sessionDir) })
    );
    const response = mockedSendResponse.mock.calls[0][2];
    expect(response.items).toEqual([expect.objectContaining({ name: 'a.txt', isFile: true })]);
  });

  it('允许范围内但不存在的路径：回失败（沿用原来的读目录错误行为）', async () => {
    const missing = path.join(CONFIG.tempDir, 'ws-file-ops-missing', 'nope');
    await handleBrowseDir(ws as never, missing, 'browseDir');
    const response = mockedSendResponse.mock.calls[0][2];
    expect(response.success).toBe(false);
    expect(response.path).toBe(path.resolve(missing));
  });
});

describe('handleGetThumbnail - 路径与大小限制', () => {
  it('范围外的文件被拒绝', async () => {
    await handleGetThumbnail(ws as never, '/etc/hosts', 'getThumbnail');
    expect(mockedSendResponse).toHaveBeenCalledWith(ws, 'getThumbnail', { success: false, error: 'Access denied' });
  });

  it('路径穿越被拒绝', async () => {
    await handleGetThumbnail(ws as never, path.join(CONFIG.tempDir, '..', 'secret.png'), 'getThumbnail');
    expect(mockedSendResponse).toHaveBeenCalledWith(ws, 'getThumbnail', { success: false, error: 'Access denied' });
  });

  it('软链接逃逸被拒绝', async () => {
    const sessionDir = makeSessionDir();
    fs.symlinkSync('/etc/hosts', path.join(sessionDir, 'hosts-link.png'));
    await handleGetThumbnail(ws as never, path.join(sessionDir, 'hosts-link.png'), 'getThumbnail');
    expect(mockedSendResponse).toHaveBeenCalledWith(ws, 'getThumbnail', { success: false, error: 'Access denied' });
  });

  it('超过大小上限的文件直接拒绝，不读内容', async () => {
    const sessionDir = makeSessionDir();
    const bigFile = path.join(sessionDir, 'big.png');
    // 稀疏文件：只占 inode，不真的写 6MB
    fs.closeSync(fs.openSync(bigFile, 'w'));
    fs.truncateSync(bigFile, MAX_THUMBNAIL_SIZE + 1);

    await handleGetThumbnail(ws as never, bigFile, 'getThumbnail');
    expect(mockedSendResponse).toHaveBeenCalledWith(ws, 'getThumbnail', {
      success: false,
      error: 'File too large for thumbnail',
    });
  });

  it('范围内的小图片返回 dataUrl', async () => {
    const sessionDir = makeSessionDir();
    const smallFile = path.join(sessionDir, 'small.png');
    fs.writeFileSync(smallFile, Buffer.from([0x89, 0x50, 0x4e, 0x47]));

    await handleGetThumbnail(ws as never, smallFile, 'getThumbnail');
    expect(mockedSendResponse).toHaveBeenCalledWith(
      ws,
      'getThumbnail',
      expect.objectContaining({
        success: true,
        name: 'small.png',
        size: 4,
        dataUrl: 'data:image/png;base64,iVBORw==',
      })
    );
  });
});
