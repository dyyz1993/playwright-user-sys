import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { ZodError } from 'zod';

/**
 * SDK 公开入参的本地校验（不依赖真实服务端）：非法入参在发请求前就抛 ZodError。
 */
const mockFetch = vi.hoisted(() => vi.fn());
vi.mock('node-fetch', () => ({ default: (...args: unknown[]) => mockFetch(...args) }));

import { Client, SessionManager } from '../../sdk/client.js';
import { Session } from '../../sdk/session.js';

function createManager(): SessionManager {
  return new Client({ apiKey: 'test-api-key', baseUrl: 'http://127.0.0.1:3000' }).sessions;
}

describe('SDK —— 构造参数', () => {
  it('合法的 apiKey + baseUrl 通过，baseUrl 缺省回落到 localhost', () => {
    const client = new Client({ apiKey: 'k', baseUrl: 'https://api.example.com/v1' });
    expect(client['baseUrl']).toBe('https://api.example.com/v1');

    const defaulted = new Client({ apiKey: 'k' });
    expect(defaulted['baseUrl']).toBe('http://localhost:3000');
  });

  it.each([
    ['apiKey 为空串', { apiKey: '' }],
    ['apiKey 只有空白', { apiKey: '   ' }],
    ['apiKey 不是字符串', { apiKey: 123 }],
    ['apiKey 缺失', { baseUrl: 'http://localhost:3000' }],
  ])('不合法的构造参数（%s）抛 ZodError', (_label, options) => {
    expect(() => new Client(options as never)).toThrow(ZodError);
  });

  it.each([
    ['没有协议', 'localhost:3000'],
    ['协议相对', '//api.example.com'],
    ['ftp 协议', 'ftp://api.example.com'],
    ['file 协议', 'file:///etc/passwd'],
    ['不是 URL', 'not a url'],
    ['空串', ''],
    ['不是字符串', 123],
  ])('baseUrl 不合法（%s）抛 ZodError', (_label, baseUrl) => {
    expect(() => new Client({ apiKey: 'k', baseUrl: baseUrl as never })).toThrow(ZodError);
  });

  it('ZodError 的 issue 里带上出错的字段名', () => {
    let caught: unknown;
    try {
      new Client({ apiKey: 'k', baseUrl: 'ftp://x' });
    } catch (error) {
      caught = error;
    }
    expect(caught).toBeInstanceOf(ZodError);
    expect((caught as ZodError).issues.some((issue) => issue.path[0] === 'baseUrl')).toBe(true);
  });
});

describe('SDK —— sessions.create', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ success: true, data: { id: 's-1' } }) });
  });

  it('合法的 options：发请求，字段原样带上', async () => {
    const manager = createManager();
    await manager.create({
      userAgent: 'UA/1.0',
      viewport: { width: 1280, height: 720 },
      browserArgs: ['--lang=zh-CN'],
    });

    expect(mockFetch).toHaveBeenCalledTimes(1);
    const [, init] = mockFetch.mock.calls[0] as [string, { body: string }];
    expect(JSON.parse(init.body)).toEqual({
      userAgent: 'UA/1.0',
      viewport: { width: 1280, height: 720 },
      browserArgs: ['--lang=zh-CN'],
    });
  });

  it('不传 options：照常发请求', async () => {
    await createManager().create();
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });

  // 已知坏样本：--no-sandbox 不在启动参数白名单里
  it('不支持的启动参数（--no-sandbox）在发请求前就抛 ZodError', async () => {
    await expect(createManager().create({ browserArgs: ['--no-sandbox'] })).rejects.toThrow(ZodError);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('拼错的字段名（顶层 strict）在发请求前就抛 ZodError', async () => {
    await expect(createManager().create({ userAgnet: 'UA' } as never)).rejects.toThrow(ZodError);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('已废弃的 user_data_dir / 不支持的 userDataDir 在发请求前就抛 ZodError', async () => {
    await expect(createManager().create({ userDataDir: '/tmp/x' } as never)).rejects.toThrow(ZodError);
    await expect(createManager().create({ headless: true } as never)).rejects.toThrow(ZodError);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it.each([
    ['viewport 尺寸非法', { viewport: { width: -1, height: 0 } }],
    ['timezone 非法', { timezone: 'Mars/Olympus' }],
    ['proxyBypass 为空串', { proxyBypass: '' }],
    ['字段类型不对', { userAgent: 123 }],
  ])('字段值不合法（%s）在发请求前就抛 ZodError', async (_label, options) => {
    await expect(createManager().create(options as never)).rejects.toThrow(ZodError);
    expect(mockFetch).not.toHaveBeenCalled();
  });
});

describe('SDK —— sessions.list', () => {
  beforeEach(() => {
    mockFetch.mockReset();
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ success: true, data: [] }) });
  });

  it('合法的分页参数：拼进查询串', async () => {
    await createManager().list(2, 50);
    const [url] = mockFetch.mock.calls[0] as [string];
    expect(url).toBe('http://127.0.0.1:3000/api/sessions?page=2&limit=50');
  });

  it('默认 page=1 / limit=10', async () => {
    await createManager().list();
    const [url] = mockFetch.mock.calls[0] as [string];
    expect(url).toBe('http://127.0.0.1:3000/api/sessions?page=1&limit=10');
  });

  it.each([
    ['page 为 0', 0, 10],
    ['page 为负数', -1, 10],
    ['page 为小数', 1.5, 10],
    ['page 是字符串', '1', 10],
    ['page 是 NaN', NaN, 10],
    ['limit 为 0', 1, 0],
    ['limit 超过 100', 1, 101],
    ['limit 是字符串', 1, '10'],
  ])('不合法的分页参数（%s）抛 ZodError，不发请求', async (_label, page, limit) => {
    await expect(createManager().list(page as number, limit as number)).rejects.toThrow(ZodError);
    expect(mockFetch).not.toHaveBeenCalled();
  });

  it('limit 恰好 100 合法', async () => {
    await createManager().list(1, 100);
    expect(mockFetch).toHaveBeenCalledTimes(1);
  });
});

describe('SDK —— session.uploadFile', () => {
  const MAX_FILE_SIZE = 100 * 1024 * 1024;
  let session: Session;

  beforeEach(() => {
    mockFetch.mockReset();
    session = new Session('http://127.0.0.1:3000', 'k', { id: 's-1', status: 'connected' });
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it('Buffer 分支：超过 100MB 在发请求前就抛错，文案和路径分支一致', async () => {
    const oversize = Buffer.alloc(MAX_FILE_SIZE + 1, 1);
    await expect(session.uploadFile(oversize, '#file-input')).rejects.toThrow(
      `文件大小 ${MAX_FILE_SIZE + 1} 超过限制 ${MAX_FILE_SIZE}`
    );
    expect(mockFetch).not.toHaveBeenCalled();
  }, 30000);

  it('Buffer 分支：合法大小照常上传（请求发出去）', async () => {
    mockFetch.mockResolvedValue({ ok: true, json: async () => ({ data: { machineFilePath: '/tmp/s-1/a.txt' } }) });
    const result = await session.uploadFile(Buffer.from('hello'), '#file-input', { filename: 'a.txt' });
    expect(result.success).toBe(true);
    expect(mockFetch).toHaveBeenCalledTimes(2);
  });
});
