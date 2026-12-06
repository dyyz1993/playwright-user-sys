import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../machine/grpc/system-info.js', () => ({
  getCpuUsage: vi.fn().mockReturnValue(45.5),
  getCpuUsages: vi.fn().mockReturnValue({ cpu: 45.5, hostCpu: 45.5 }),
  getMemoryUsage: vi.fn().mockReturnValue(62.3),
  getDiskUsage: vi.fn().mockResolvedValue(55.1),
}));

vi.mock('../../../../machine/health.service.js', () => ({ setGrpcConnected: vi.fn() }));

const mockBrowserService = vi.hoisted(() => ({
  getActiveSessions: vi.fn().mockReturnValue(3),
  sessionKeys: vi.fn().mockReturnValue([]),
  sessionLastActivity: vi.fn().mockReturnValue([]),
  closeBrowser: vi.fn().mockResolvedValue(true),
  closeAllBrowsers: vi.fn().mockResolvedValue(undefined),
  takeScreenshot: vi.fn().mockResolvedValue('/screenshots/a.jpeg'),
}));

vi.mock('../../../../machine/browser.service.js', () => ({ browserService: mockBrowserService }));

const mockLogger = vi.hoisted(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() }));
vi.mock('@shared/utils/logger.js', () => ({ logger: mockLogger }));

import { ConnectionManager } from '@machine/grpc/connection-manager.js';

const SESSION_ID = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';

describe('machine ConnectionManager —— 管理端流消息的形状校验', () => {
  let onDisconnected: ReturnType<typeof vi.fn>;
  let onReconnectNeeded: ReturnType<typeof vi.fn>;
  let dataHandler: (_message: unknown) => void;
  let mockWrite: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    vi.clearAllMocks();
    onDisconnected = vi.fn();
    onReconnectNeeded = vi.fn();
    const handlers: Record<string, (_message: unknown) => void> = {};
    mockWrite = vi.fn().mockReturnValue(true);
    const mockCall = {
      on: vi.fn((event: string, handler: (_message: unknown) => void) => {
        handlers[event] = handler;
      }),
      write: mockWrite,
      end: vi.fn(),
    };
    const cm = new ConnectionManager('machine-001', onDisconnected, onReconnectNeeded);
    cm.setConnected(true);
    cm.setupStreamHandlers(mockCall as unknown as Record<string, unknown>);
    dataHandler = handlers['data'];
    mockBrowserService.closeBrowser.mockResolvedValue(true);
  });

  const settle = () => new Promise((resolve) => setTimeout(resolve, 10));

  it('合法的 close_browser：关浏览器', async () => {
    dataHandler({ close_browser: { session_id: SESSION_ID } });
    await settle();
    expect(mockBrowserService.closeBrowser).toHaveBeenCalledWith(SESSION_ID);
    expect(mockLogger.warn).not.toHaveBeenCalledWith(expect.stringContaining('忽略不合法'), expect.anything());
  });

  it('合法的 heartbeat_request：回心跳', async () => {
    dataHandler({ heartbeat_request: { timestamp: '1700000000000' } });
    await settle();
    expect(mockWrite).toHaveBeenCalledWith(expect.objectContaining({ heartbeat: expect.anything() }));
  });

  it('合法的 restart：走重启流程（这里只断言不因为校验被忽略）', async () => {
    dataHandler({ restart: { timestamp: '1700000000000' } });
    await settle();
    expect(mockLogger.warn).not.toHaveBeenCalledWith(expect.stringContaining('忽略不合法'), expect.anything());
  });

  it('proto 默认值形态的消息（没选中的分支是 null）按未知消息处理，不算校验失败', async () => {
    dataHandler({ heartbeat_request: null, close_browser: null, restart: null });
    await settle();
    expect(mockLogger.warn).not.toHaveBeenCalledWith(expect.stringContaining('忽略不合法'), expect.anything());
    expect(mockBrowserService.closeBrowser).not.toHaveBeenCalled();
  });

  it.each([
    ['close_browser 的 session_id 是路径', { close_browser: { session_id: '../../etc/passwd' } }],
    ['close_browser 的 session_id 为空', { close_browser: { session_id: '' } }],
    ['close_browser 不是对象', { close_browser: 'sess-1' }],
    ['heartbeat_request 的 timestamp 不是数字', { heartbeat_request: { timestamp: 'abc' } }],
    ['heartbeat_request 不是对象', { heartbeat_request: 1 }],
    ['restart 的 timestamp 不是数字', { restart: { timestamp: 'now' } }],
    ['restart 不是对象', { restart: 'yes' }],
    ['request_screenshot 的 session_id 非法', { request_screenshot: { session_id: '../x' } }],
    ['error 不是对象', { error: 'oops' }],
  ])('非法消息（%s）：warn + 忽略，流不崩', async (_label, message) => {
    dataHandler(message);
    await settle();

    expect(mockLogger.warn).toHaveBeenCalledWith(expect.stringContaining('忽略不合法的管理端消息'));
    expect(mockBrowserService.closeBrowser).not.toHaveBeenCalled();
    expect(mockBrowserService.takeScreenshot).not.toHaveBeenCalled();
    expect(mockBrowserService.closeAllBrowsers).not.toHaveBeenCalled();
    expect(mockWrite).not.toHaveBeenCalled();
  });

  it('非法消息之后流还能继续处理合法消息', async () => {
    dataHandler({ close_browser: { session_id: '../x' } });
    await settle();
    expect(mockBrowserService.closeBrowser).not.toHaveBeenCalled();

    dataHandler({ close_browser: { session_id: SESSION_ID } });
    await settle();
    expect(mockBrowserService.closeBrowser).toHaveBeenCalledWith(SESSION_ID);
  });
});
