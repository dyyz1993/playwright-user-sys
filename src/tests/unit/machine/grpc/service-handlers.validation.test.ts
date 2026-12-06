import { describe, it, expect, vi, beforeEach } from 'vitest';
import * as grpc from '@grpc/grpc-js';
import path from 'path';

const mockBrowserService = vi.hoisted(() => ({
  closeBrowser: vi.fn().mockResolvedValue(true),
  launchBrowser: vi.fn(),
  getActiveSessions: vi.fn().mockReturnValue(0),
}));

vi.mock('../../../../machine/browser.service.js', () => ({ browserService: mockBrowserService }));

const mockStoreFile = vi.hoisted(() => vi.fn());
const mockDownloadFromUrl = vi.hoisted(() => vi.fn());
const mockInjectFile = vi.hoisted(() => vi.fn());

vi.mock('../../../../machine/services/file.service.js', () => ({
  fileService: { storeFile: mockStoreFile, downloadFromUrl: mockDownloadFromUrl },
}));

vi.mock('../../../../machine/services/browser-inject.service.js', () => ({
  browserInjectService: { injectFile: mockInjectFile },
}));

vi.mock('../../../../machine/config.js', () => ({
  CONFIG: { tempDir: '/data/playwright/temp' },
}));

vi.mock('../../../../machine/health.service.js', () => ({ setGrpcConnected: vi.fn() }));
vi.mock('../../../../machine/grpc/system-info.js', () => ({
  getCpuUsage: vi.fn().mockReturnValue(10),
  getCpuUsages: vi.fn().mockReturnValue({ cpu: 10, hostCpu: 10 }),
  getMemoryUsage: vi.fn().mockReturnValue(20),
  getDiskUsage: vi.fn().mockResolvedValue(30),
}));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

import { serviceImplementation } from '@machine/grpc/service-handlers.js';
import { MAX_UPLOAD_BYTES } from '@machine/grpc/request.schema.js';

type Callback = (_err: grpc.ServiceError | null, _response?: unknown) => void;

function run(
  handler: (_call: grpc.ServerUnaryCall<unknown, unknown>, _callback: Callback) => unknown,
  request: unknown
): Promise<{ err: grpc.ServiceError | null; response: unknown }> {
  const call = { request, metadata: { get: () => [] } } as unknown as grpc.ServerUnaryCall<unknown, unknown>;
  return new Promise((resolve, reject) => {
    try {
      handler(call, (err, response) => resolve({ err, response }));
    } catch (error) {
      reject(error);
    }
  });
}

const SESSION_ID = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';

describe('machine gRPC service-handlers —— CloseBrowser', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockBrowserService.closeBrowser.mockResolvedValue(true);
  });

  it('合法请求：回 closed', async () => {
    const { err, response } = await run(serviceImplementation.CloseBrowser, { session_id: SESSION_ID });
    expect(err).toBeNull();
    expect(response).toEqual({ session_id: SESSION_ID, status: 'closed', error: '', duration: 0 });
    expect(mockBrowserService.closeBrowser).toHaveBeenCalledWith(SESSION_ID);
  });

  it.each([
    ['session_id 路径穿越', { session_id: '../../etc/passwd' }],
    ['session_id 为空', { session_id: '' }],
    ['session_id 不是字符串', { session_id: 123 }],
    ['request 为 null', null],
  ])('非法请求（%s）回 INVALID_ARGUMENT，不去关浏览器', async (_label, request) => {
    const { err } = await run(serviceImplementation.CloseBrowser, request);
    expect(err?.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(err?.message).toContain('无效的关闭浏览器请求');
    expect(mockBrowserService.closeBrowser).not.toHaveBeenCalled();
  });
});

describe('machine gRPC service-handlers —— TransferFile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockStoreFile.mockResolvedValue({
      filePath: '/data/playwright/temp/sess-1/1-a-report.pdf',
      originalName: 'report.pdf',
    });
  });

  it('合法请求：落盘并回路径 / 大小', async () => {
    const { err, response } = await run(serviceImplementation.TransferFile, {
      session_id: SESSION_ID,
      filename: 'report.pdf',
      data: Buffer.from('hello'),
    });
    expect(err).toBeNull();
    expect(response).toEqual({
      success: true,
      error: '',
      machine_file_path: '/data/playwright/temp/sess-1/1-a-report.pdf',
      filename: 'report.pdf',
      size: 5,
    });
    expect(mockStoreFile).toHaveBeenCalledWith(SESSION_ID, 'report.pdf', expect.any(Buffer));
  });

  it.each([
    ['session_id 非法', { session_id: '../x' }],
    ['filename 带分隔符', { filename: 'evil\u0000.sh' }],
    ['filename 超长', { filename: `${'a'.repeat(256)}.txt` }],
    ['data 不是二进制', { data: 'text' }],
    ['data 缺失', { data: undefined }],
  ])('非法请求（%s）回 INVALID_ARGUMENT，不落盘也不占并发名额', async (_label, override) => {
    const { err } = await run(serviceImplementation.TransferFile, {
      session_id: SESSION_ID,
      filename: 'a.txt',
      data: Buffer.from('x'),
      ...override,
    });
    expect(err?.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(err?.message).toContain('无效的文件传输请求');
    expect(mockStoreFile).not.toHaveBeenCalled();
  });

  it('超过 100MB 回 INVALID_ARGUMENT，不落盘', async () => {
    const { err } = await run(serviceImplementation.TransferFile, {
      session_id: SESSION_ID,
      filename: 'big.bin',
      data: Buffer.alloc(MAX_UPLOAD_BYTES + 1),
    });
    expect(err?.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(err?.message).toContain('文件大小超过限制');
    expect(mockStoreFile).not.toHaveBeenCalled();
  }, 30000);

  it('filename 带路径时只留文件名再去落盘', async () => {
    await run(serviceImplementation.TransferFile, {
      session_id: SESSION_ID,
      filename: '../../evil.sh',
      data: Buffer.from('x'),
    });
    expect(mockStoreFile).toHaveBeenCalledWith(SESSION_ID, 'evil.sh', expect.any(Buffer));
  });
});

describe('machine gRPC service-handlers —— DownloadAndInjectFile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockDownloadFromUrl.mockResolvedValue({ filePath: '/data/playwright/temp/sess-1/f.zip', size: 10 });
    mockInjectFile.mockResolvedValue({ success: true });
  });

  const valid = {
    session_id: SESSION_ID,
    url: 'https://example.com/file.zip',
    selector: '#file-input',
    frame_selector: 'iframe#editor',
    filename: 'custom.zip',
    download_timeout: '5000',
  };

  it('合法请求：下载并注入，download_timeout 从字符串变回数字', async () => {
    const { err, response } = await run(serviceImplementation.DownloadAndInjectFile, valid);
    expect(err).toBeNull();
    expect(response).toEqual(expect.objectContaining({ success: true, filename: 'custom.zip', size: 10 }));
    expect(mockDownloadFromUrl).toHaveBeenCalledWith(SESSION_ID, 'https://example.com/file.zip', {
      filename: 'custom.zip',
      timeout: 5000,
    });
    expect(mockInjectFile).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      filePath: '/data/playwright/temp/sess-1/f.zip',
      selector: '#file-input',
      frameSelector: 'iframe#editor',
    });
  });

  it('没传可选字段（proto 默认值）时交给 service 的仍然是 undefined', async () => {
    await run(serviceImplementation.DownloadAndInjectFile, {
      session_id: SESSION_ID,
      url: 'https://example.com/file.zip',
      selector: '#file-input',
      frame_selector: '',
      filename: '',
      download_timeout: '0',
    });
    expect(mockDownloadFromUrl).toHaveBeenCalledWith(SESSION_ID, 'https://example.com/file.zip', {
      filename: undefined,
      timeout: undefined,
    });
    expect(mockInjectFile).toHaveBeenCalledWith(expect.objectContaining({ frameSelector: undefined }));
  });

  it.each([
    ['file 协议的 url', { url: 'file:///etc/passwd' }],
    ['没有协议的 url', { url: 'example.com/f' }],
    ['空 url', { url: '' }],
    ['selector 超长', { selector: 'a'.repeat(2049) }],
    ['filename 带分隔符', { filename: 'a\\b.zip' }],
    ['download_timeout 太小', { download_timeout: '999' }],
    ['download_timeout 太大', { download_timeout: '600001' }],
    ['download_timeout 非数字', { download_timeout: 'abc' }],
    ['session_id 非法', { session_id: '../x' }],
  ])('非法请求（%s）回 INVALID_ARGUMENT，不发下载', async (_label, override) => {
    const { err } = await run(serviceImplementation.DownloadAndInjectFile, { ...valid, ...override });
    expect(err?.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(err?.message).toContain('无效的下载并注入请求');
    expect(mockDownloadFromUrl).not.toHaveBeenCalled();
    expect(mockInjectFile).not.toHaveBeenCalled();
  });
});

describe('machine gRPC service-handlers —— InjectFile', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockInjectFile.mockResolvedValue({ success: true });
  });

  const valid = {
    session_id: SESSION_ID,
    machine_file_path: '/data/playwright/temp/sess-1/f.zip',
    selector: '#file-input',
    frame_selector: '',
  };

  it('合法请求：注入成功', async () => {
    const { err, response } = await run(serviceImplementation.InjectFile, valid);
    expect(err).toBeNull();
    expect(response).toEqual(
      expect.objectContaining({ success: true, machine_file_path: '/data/playwright/temp/sess-1/f.zip' })
    );
    expect(mockInjectFile).toHaveBeenCalledWith({
      sessionId: SESSION_ID,
      filePath: '/data/playwright/temp/sess-1/f.zip',
      selector: '#file-input',
      frameSelector: undefined,
    });
  });

  it('TransferFile 默认落盘目录（相对 cwd 的 data/temp）下的路径：合法，注入时用解析后的绝对路径，响应回显原值', async () => {
    const { err, response } = await run(serviceImplementation.InjectFile, {
      ...valid,
      machine_file_path: 'data/temp/sess-1/f.zip',
    });
    expect(err).toBeNull();
    expect(mockInjectFile).toHaveBeenCalledWith(
      expect.objectContaining({ filePath: path.resolve('data', 'temp', 'sess-1', 'f.zip') })
    );
    expect(response).toEqual(expect.objectContaining({ machine_file_path: 'data/temp/sess-1/f.zip' }));
  });

  // 已知坏样本：借 InjectFile 让 machine 读临时目录之外的文件
  it.each([
    ['越出临时目录', { machine_file_path: '/data/playwright/temp/../../etc/passwd' }],
    ['系统文件', { machine_file_path: '/etc/passwd' }],
    ['同前缀的兄弟目录', { machine_file_path: '/data/playwright/temp-evil/a.txt' }],
    ['空路径', { machine_file_path: '' }],
    ['带控制字符', { machine_file_path: '/data/playwright/temp/a\u0000.txt' }],
    ['selector 超长', { selector: 'a'.repeat(2049) }],
    ['session_id 非法', { session_id: '../x' }],
  ])('非法请求（%s）回 INVALID_ARGUMENT，不注入', async (_label, override) => {
    const { err } = await run(serviceImplementation.InjectFile, { ...valid, ...override });
    expect(err?.code).toBe(grpc.status.INVALID_ARGUMENT);
    expect(err?.message).toContain('无效的文件注入请求');
    expect(mockInjectFile).not.toHaveBeenCalled();
  });
});
