/**
 * 云端（远程浏览器）会话的文件操作守卫（PR-1）单元测试。
 * remote 会话上：文件上传（start/chunk）、文件注入、fileChooserSelect、下载列表 / 内容 / savePdf
 * 都在入口回结构化错误「云端会话暂不支持本机文件上传/下载」，不走到落盘那一步；
 * 本地会话不受影响（上传照旧成功）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const mockSessionManager = vi.hoisted(() => ({
  getSession: vi.fn(() => undefined),
}));

vi.mock('../../../../machine/browser.service.js', () => ({
  browserService: mockSessionManager,
  sessionManager: mockSessionManager,
}));

/** CONFIG.tempDir 每个用例指向当次的临时目录（对象引用不变，值在 beforeEach 里换） */
const mockConfig = vi.hoisted(() => ({
  tempDir: '/tmp/pus-remote-file-guard-default',
  dataDir: '/tmp/pus-remote-file-guard-default',
}));
vi.mock('../../../../machine/config.js', () => ({
  CONFIG: mockConfig,
  default: mockConfig,
}));

const mockSendResponse = vi.hoisted(() => vi.fn());
const mockSendNotification = vi.hoisted(() => vi.fn());
vi.mock('../../../../machine/session_handlers/events-helpers.js', () => ({
  sendResponse: mockSendResponse,
  sendNotification: mockSendNotification,
}));

const mockInjectService = vi.hoisted(() => ({ injectFile: vi.fn(async () => ({ success: true })) }));
vi.mock('../../../../machine/services/browser-inject.service.js', () => ({
  browserInjectService: mockInjectService,
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

let tempDir: string;

beforeEach(() => {
  vi.clearAllMocks();
  mockSessionManager.getSession.mockReturnValue(undefined);
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pus-remote-file-guard-'));
  mockConfig.tempDir = tempDir;
  mockConfig.dataDir = tempDir;
});

afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

async function importModules() {
  const form = await import('../../../../machine/session_handlers/events-form.js');
  const fileOps = await import('../../../../machine/session_handlers/events-file-ops.js');
  const downloads = await import('../../../../machine/session_handlers/events-downloads.js');
  const { REMOTE_FILE_UNSUPPORTED_MESSAGE } = await import('../../../../machine/session_handlers/remote-file-guard.js');
  return { form, fileOps, downloads, REMOTE_FILE_UNSUPPORTED_MESSAGE };
}

function makeWs(): unknown {
  return { readyState: 1, send: vi.fn() };
}

const REMOTE_SESSION = {
  remote: { provider: 'cf-main', providerSessionId: 'cf-1', upstreamWs: 'wss://x', connectedAt: 1 },
};

describe('remote 会话：文件操作入口全部回结构化错误', () => {
  it('F-01: fileUploadStart 拒绝，且不在本机建目录 / 落盘', async () => {
    const { fileOps, REMOTE_FILE_UNSUPPORTED_MESSAGE } = await importModules();
    mockSessionManager.getSession.mockReturnValue(REMOTE_SESSION);

    const ws = makeWs();
    await fileOps.handleFileUploadStart(
      ws as never,
      's1',
      { filename: 'a.txt', totalChunks: 1, size: 3 },
      'fileUploadStart',
      'req-1'
    );

    expect(mockSendResponse).toHaveBeenCalledWith(
      ws,
      'fileUploadStart',
      { success: false, error: REMOTE_FILE_UNSUPPORTED_MESSAGE },
      'req-1'
    );
    // 没有在本机 temp 目录里为会话建目录
    expect(fs.existsSync(path.join(tempDir, 's1'))).toBe(false);
  });

  it('F-02: fileUploadChunk 拒绝', async () => {
    const { fileOps, REMOTE_FILE_UNSUPPORTED_MESSAGE } = await importModules();
    mockSessionManager.getSession.mockReturnValue(REMOTE_SESSION);

    const ws = makeWs();
    await fileOps.handleFileUploadChunk(
      ws as never,
      's1',
      { chunkIndex: 0, chunk: 'aGk=', isLast: true },
      'fileUploadChunk',
      'req-2'
    );

    expect(mockSendResponse).toHaveBeenCalledWith(
      ws,
      'fileUploadChunk',
      { success: false, error: REMOTE_FILE_UNSUPPORTED_MESSAGE },
      'req-2'
    );
  });

  it('F-03: fileInjectInBrowser 拒绝，且不触发注入服务', async () => {
    const { fileOps, REMOTE_FILE_UNSUPPORTED_MESSAGE } = await importModules();
    mockSessionManager.getSession.mockReturnValue(REMOTE_SESSION);

    const ws = makeWs();
    await fileOps.handleFileInjectInBrowser(
      ws as never,
      's1',
      { filepath: '/tmp/x', selector: 'input' },
      'fileInjectInBrowser',
      'req-3'
    );

    expect(mockSendResponse).toHaveBeenCalledWith(
      ws,
      'fileInjectInBrowser',
      { success: false, error: REMOTE_FILE_UNSUPPORTED_MESSAGE },
      'req-3'
    );
    expect(mockInjectService.injectFile).not.toHaveBeenCalled();
  });

  it('F-04: injectFile（通知式）拒绝，回 injectResult 失败通知', async () => {
    const { fileOps, REMOTE_FILE_UNSUPPORTED_MESSAGE } = await importModules();
    mockSessionManager.getSession.mockReturnValue(REMOTE_SESSION);

    const ws = makeWs();
    await fileOps.handleInjectFile(ws as never, 's1', 'file-1', 'input[type="file"]', {} as never);

    // sendNotification 的第一个参数是 ws，toHaveBeenCalledWith 必须带上全参
    expect(mockSendNotification).toHaveBeenCalledWith(ws, 'injectResult', {
      success: false,
      error: REMOTE_FILE_UNSUPPORTED_MESSAGE,
    });
  });

  it('F-05: fileChooserSelect 拒绝（filePaths 是机器端本机路径）', async () => {
    const { form, REMOTE_FILE_UNSUPPORTED_MESSAGE } = await importModules();
    mockSessionManager.getSession.mockReturnValue(REMOTE_SESSION);

    const ws = makeWs();
    await form.handleFileChooserSelect(
      ws as never,
      's1',
      {} as never,
      { filePaths: ['/tmp/a.txt'] },
      'fileChooserSelect',
      'req-4'
    );

    expect(mockSendResponse).toHaveBeenCalledWith(
      ws,
      'fileChooserSelect',
      { success: false, error: REMOTE_FILE_UNSUPPORTED_MESSAGE },
      'req-4'
    );
  });

  it('F-06: downloadList / downloadContent / savePdf 三条下载路径都拒绝', async () => {
    const { downloads, REMOTE_FILE_UNSUPPORTED_MESSAGE } = await importModules();
    mockSessionManager.getSession.mockReturnValue(REMOTE_SESSION);
    const ws = makeWs();

    await downloads.handleDownloadList(ws as never, 's1', 'req-5');
    expect(mockSendResponse).toHaveBeenCalledWith(
      ws,
      'downloadList',
      { success: false, error: REMOTE_FILE_UNSUPPORTED_MESSAGE },
      'req-5'
    );

    await downloads.handleDownloadContent(ws as never, 's1', { downloadId: 'd1' }, 'req-6');
    expect(mockSendResponse).toHaveBeenCalledWith(
      ws,
      'downloadContent',
      { success: false, error: REMOTE_FILE_UNSUPPORTED_MESSAGE },
      'req-6'
    );

    await downloads.handleSavePdf(ws as never, 's1', {} as never, 'req-7');
    expect(mockSendResponse).toHaveBeenCalledWith(
      ws,
      'savePdf',
      { success: false, error: REMOTE_FILE_UNSUPPORTED_MESSAGE },
      'req-7'
    );
  });
});

describe('本地会话：文件操作不受守卫影响', () => {
  it('F-07: fileUploadStart 照旧在本机建目录并回成功', async () => {
    const { fileOps } = await importModules();
    // getSession → undefined（本地会话没有 remote 字段）
    const ws = makeWs();
    await fileOps.handleFileUploadStart(
      ws as never,
      's1',
      { filename: 'a.txt', totalChunks: 1, size: 3 },
      'fileUploadStart',
      'req-8'
    );

    expect(mockSendResponse).toHaveBeenCalledWith(
      ws,
      'fileUploadStart',
      expect.objectContaining({ success: true, filename: 'a.txt' }),
      'req-8'
    );
    const response = mockSendResponse.mock.calls[0][2] as { filepath: string };
    expect(response.filepath.startsWith(tempDir)).toBe(true);
    expect(fs.existsSync(path.dirname(response.filepath))).toBe(true);
  });

  it('F-08: downloadList 本地会话照常返回（空列表）', async () => {
    const { downloads } = await importModules();
    const ws = makeWs();
    await downloads.handleDownloadList(ws as never, 's1', 'req-9');
    expect(mockSendResponse).toHaveBeenCalledWith(ws, 'downloadList', { success: true, downloads: [] }, 'req-9');
  });
});
