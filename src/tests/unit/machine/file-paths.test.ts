import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import fs from 'fs';
import net from 'net';
import os from 'os';
import path from 'path';
import http from 'http';

vi.mock('../../../machine/browser.service.js', () => ({
  browserService: {},
  sessionManager: { getPort: vi.fn(), getPath: vi.fn() },
}));

vi.mock('../../../machine/session_handlers/events.handler.js', () => ({
  handleEventsConnection: vi.fn(),
}));

vi.mock('../../../machine/session_handlers/stream.handler.js', () => ({
  handleStreamConnection: vi.fn(),
}));

import { FileService } from '../../../machine/services/file.service.js';
import { ProxyService } from '../../../machine/proxy.service.js';
import { startHealthServer, stopHealthServer } from '../../../machine/health.service.js';
import { handleEventsConnection } from '../../../machine/session_handlers/events.handler.js';
import { CONFIG } from '../../../machine/config.js';
import type { MachineConfig } from '../../../machine/types.js';

const mockedHandleEventsConnection = vi.mocked(handleEventsConnection);

let tempDir: string;

beforeEach(() => {
  vi.clearAllMocks();
  tempDir = fs.mkdtempSync(path.join(os.tmpdir(), 'machine-paths-'));
});

afterEach(() => {
  fs.rmSync(tempDir, { recursive: true, force: true });
});

describe('FileService - 路径校验', () => {
  it('validateFilePath：tempDir 下的路径通过', () => {
    const service = new FileService({ tempDir });
    expect(service.validateFilePath(path.join(tempDir, 'sess', 'a.txt'))).toBe(true);
    expect(service.validateFilePath(tempDir)).toBe(true);
  });

  it('validateFilePath：同前缀的兄弟目录被拒绝（旧的 startsWith 会放行）', () => {
    const service = new FileService({ tempDir });
    const sibling = tempDir + '-evil';
    try {
      fs.mkdirSync(sibling);
      fs.writeFileSync(path.join(sibling, 'a.txt'), 'x');
      expect(service.validateFilePath(path.join(sibling, 'a.txt'))).toBe(false);
    } finally {
      fs.rmSync(sibling, { recursive: true, force: true });
    }
  });

  it('validateFilePath：../ 逃逸与范围外路径被拒绝', () => {
    const service = new FileService({ tempDir });
    expect(service.validateFilePath(path.join(tempDir, '..', 'a.txt'))).toBe(false);
    expect(service.validateFilePath('/etc/passwd')).toBe(false);
  });

  it('storeChunk / completeFile：非法 sessionId、fileId 被拒绝，不在 tempDir 外落盘', async () => {
    const service = new FileService({ tempDir });
    const sentinel = path.join(tempDir, 'sentinel.txt');
    fs.writeFileSync(sentinel, 'x');

    await expect(service.storeChunk('../escape', 'f1', Buffer.from('a'), 0)).rejects.toThrow();
    await expect(service.storeChunk('sess', '../../escape', Buffer.from('a'), 0)).rejects.toThrow();
    await expect(service.completeFile('../escape', 'f1', 'a.txt')).rejects.toThrow();
    await expect(service.storeFile('../escape', 'a.txt', Buffer.from('a'))).rejects.toThrow();

    expect(fs.existsSync(path.join(tempDir, '..', 'escape'))).toBe(false);
    expect(fs.readFileSync(sentinel, 'utf8')).toBe('x');
  });

  it('cleanupSessionFiles：非法 sessionId 被拒绝，不会递归删除别的目录', async () => {
    const service = new FileService({ tempDir });
    const victimDir = fs.mkdtempSync(path.join(tempDir, 'victim-'));
    const victimFile = path.join(victimDir, 'keep.txt');
    fs.writeFileSync(victimFile, 'keep');

    await expect(service.cleanupSessionFiles(victimDir)).rejects.toThrow();
    await expect(service.cleanupSessionFiles('..')).rejects.toThrow();

    expect(fs.readFileSync(victimFile, 'utf8')).toBe('keep');
  });

  it('合法 sessionId 照常工作', async () => {
    const service = new FileService({ tempDir });
    await service.storeChunk('550e8400-e29b-41d4-a716-446655440000', 'f1', Buffer.from('abc'), 0);
    const finalPath = await service.completeFile('550e8400-e29b-41d4-a716-446655440000', 'f1', 'report.pdf');
    expect(fs.readFileSync(finalPath, 'utf8')).toBe('abc');
    expect(finalPath.startsWith(path.resolve(tempDir))).toBe(true);
  });
});

describe('ProxyService - WebSocket upgrade 的 sessionId', () => {
  function makeUpgradeArgs(url: string) {
    const socket = { write: vi.fn(), destroy: vi.fn() } as unknown as net.Socket;
    const req = { url, headers: { host: 'machine.local' } } as unknown as http.IncomingMessage;
    return { req, socket };
  }

  function upgrade(service: ProxyService, url: string) {
    const { req, socket } = makeUpgradeArgs(url);
    const internals = service as unknown as {
      handleWebSocketUpgrade: (_req: http.IncomingMessage, _socket: net.Socket, _head: Buffer) => void;
    };
    internals.handleWebSocketUpgrade(req, socket, Buffer.alloc(0));
    return socket as unknown as { write: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn> };
  }

  function makeService() {
    const service = new ProxyService({} as MachineConfig);
    type UpgradeHandler = (
      _req: unknown,
      _socket: unknown,
      _head: unknown,
      _callback: (_client: unknown) => void
    ) => void;
    const wss = (service as unknown as { wss: { handleUpgrade: UpgradeHandler } }).wss;
    vi.spyOn(wss, 'handleUpgrade').mockImplementation((_req, _socket, _head, callback) => {
      callback({ readyState: 0 });
    });
    return service;
  }

  it.each([
    ['query 里带路径穿越', '/ws/x/events?sessionId=../../etc'],
    ['query 里是 ..', '/ws/x/events?sessionId=..'],
    ['路径段里带路径穿越', '/ws/..%2F..%2Fetc/events'],
    ['路径段里带点号', '/ws/a.b/events'],
    ['query 里带空格', '/ws/x/events?sessionId=a%20b'],
    ['超过 128 位', `/ws/x/events?sessionId=${'a'.repeat(129)}`],
  ])('sessionId 非法（%s）时回 400', (_label, url) => {
    const service = makeService();
    const socket = upgrade(service, url);

    expect(socket.write).toHaveBeenCalledWith('HTTP/1.1 400 Bad Request\r\n\r\n');
    expect(socket.destroy).toHaveBeenCalled();
    expect(mockedHandleEventsConnection).not.toHaveBeenCalled();
  });

  it('sessionId 合法（uuid，来自 query 或路径）时进入 /events 处理器', () => {
    const sessionId = '550e8400-e29b-41d4-a716-446655440000';
    const service = makeService();

    const fromQuery = upgrade(service, `/ws/${sessionId}/events?sessionId=${sessionId}`);
    expect(mockedHandleEventsConnection).toHaveBeenLastCalledWith(expect.anything(), sessionId);

    const fromPath = upgrade(service, `/ws/${sessionId}/events`);
    expect(mockedHandleEventsConnection).toHaveBeenLastCalledWith(expect.anything(), sessionId);

    for (const socket of [fromQuery, fromPath]) {
      expect(socket.write).not.toHaveBeenCalledWith('HTTP/1.1 400 Bad Request\r\n\r\n');
      expect(socket.destroy).not.toHaveBeenCalled();
    }
  });
});

// 健康服务的监听地址和默认端口在模块加载时从环境变量读一次（machine/config.ts），运行时再改环境变量不生效。
// 测试只监听回环地址：必须在 import 之前设好，并在本文件结束后恢复，不影响同一个进程里后面的测试文件
const savedHealthEnv = vi.hoisted(() => {
  const saved = {
    host: process.env.MACHINE_HEALTH_HOST,
    port: process.env.MACHINE_HEALTH_PORT,
  };
  process.env.MACHINE_HEALTH_HOST = '127.0.0.1';
  return saved;
});

describe('machine health - /screenshots 静态文件', () => {
  let baseUrl: string;

  beforeEach(async () => {
    const probe = net.createServer();
    const port: number = await new Promise((resolve) => {
      probe.listen(0, '127.0.0.1', () => resolve((probe.address() as net.AddressInfo).port));
    });
    await new Promise((resolve) => probe.close(resolve));
    // 端口显式传进去：每条用例要用新的空闲端口，不能依赖模块加载时读到的 MACHINE_HEALTH_PORT
    startHealthServer(port);
    baseUrl = `http://127.0.0.1:${port}`;
  });

  afterEach(async () => {
    await stopHealthServer();
  });

  afterAll(() => {
    for (const [key, value] of [
      ['MACHINE_HEALTH_HOST', savedHealthEnv.host],
      ['MACHINE_HEALTH_PORT', savedHealthEnv.port],
    ] as const) {
      if (value === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = value;
      }
    }
  });

  function get(urlPath: string): Promise<{ status: number; contentType: string; body: string }> {
    return new Promise((resolve, reject) => {
      http
        .get(baseUrl + urlPath, (res) => {
          const chunks: Buffer[] = [];
          res.on('data', (c: Buffer) => chunks.push(c));
          res.on('end', () =>
            resolve({
              status: res.statusCode ?? 0,
              contentType: String(res.headers['content-type'] ?? ''),
              body: Buffer.concat(chunks).toString('utf8'),
            })
          );
        })
        .on('error', reject);
    });
  }

  it('screenshots 目录里的文件可以读', async () => {
    const dir = path.join(CONFIG.dataDir, 'screenshots');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `ok-${Date.now()}.jpg`);
    fs.writeFileSync(file, 'jpeg-bytes');
    try {
      const res = await get(`/screenshots/${path.basename(file)}`);
      expect(res.status).toBe(200);
      expect(res.body).toBe('jpeg-bytes');
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  it('路径穿越 / 不存在的文件回 404 或 403，不泄漏内容', async () => {
    const secretDir = path.join(CONFIG.dataDir, 'screenshots-evil');
    fs.mkdirSync(secretDir, { recursive: true });
    const secret = path.join(secretDir, 'secret.jpg');
    fs.writeFileSync(secret, 'secret-bytes');
    try {
      for (const urlPath of [
        '/screenshots/..%2Fscreenshots-evil%2Fsecret.jpg',
        '/screenshots/..%2fsecret.jpg',
        '/screenshots/%2e%2e%2fsecret.jpg',
      ]) {
        const res = await get(urlPath);
        // 404：文件不存在；403：文件名以 `..` 开头被根目录检查保守拒绝。两种都不能泄漏内容
        expect([403, 404]).toContain(res.status);
        expect(res.body).not.toContain('secret-bytes');
      }
    } finally {
      fs.rmSync(secretDir, { recursive: true, force: true });
    }
  });

  // 云端会话的截图是 .webp（PR-4），本地会话仍是 .jpeg：Content-Type 按后缀给，不再写死 image/jpeg
  it('Content-Type 按后缀：.webp → image/webp', async () => {
    const dir = path.join(CONFIG.dataDir, 'screenshots');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `remote-${Date.now()}.webp`);
    fs.writeFileSync(file, 'webp-bytes');
    try {
      const res = await get(`/screenshots/${path.basename(file)}`);
      expect(res.status).toBe(200);
      expect(res.contentType).toBe('image/webp');
    } finally {
      fs.rmSync(file, { force: true });
    }
  });

  it('Content-Type 按后缀：.jpeg / .jpg → image/jpeg', async () => {
    const dir = path.join(CONFIG.dataDir, 'screenshots');
    fs.mkdirSync(dir, { recursive: true });
    const jpegFile = path.join(dir, `local-${Date.now()}.jpeg`);
    const jpgFile = path.join(dir, `local-${Date.now()}.jpg`);
    fs.writeFileSync(jpegFile, 'jpeg-bytes');
    fs.writeFileSync(jpgFile, 'jpg-bytes');
    try {
      const jpegRes = await get(`/screenshots/${path.basename(jpegFile)}`);
      expect(jpegRes.contentType).toBe('image/jpeg');
      const jpgRes = await get(`/screenshots/${path.basename(jpgFile)}`);
      expect(jpgRes.contentType).toBe('image/jpeg');
    } finally {
      fs.rmSync(jpegFile, { force: true });
      fs.rmSync(jpgFile, { force: true });
    }
  });

  it('Content-Type 按后缀：不认识的后缀 → application/octet-stream', async () => {
    const dir = path.join(CONFIG.dataDir, 'screenshots');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `odd-${Date.now()}.png`);
    fs.writeFileSync(file, 'png-bytes');
    try {
      const res = await get(`/screenshots/${path.basename(file)}`);
      expect(res.status).toBe(200);
      expect(res.contentType).toBe('application/octet-stream');
    } finally {
      fs.rmSync(file, { force: true });
    }
  });
});
