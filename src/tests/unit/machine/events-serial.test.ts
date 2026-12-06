/**
 * 机器端：同一条 /events 连接上的消息必须按到达顺序串行处理。
 * 以前 ws.on('message') 里直接调 handleIncomingEventMessage 不等待，按下 / 抬起 / 点击会并发执行，
 * 顺序可能反过来（旧版 viewer 的 mousedown 还没处理完，mouseup 就到了，远端报 "'left' is not pressed"）。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'events';
import type { WebSocket } from 'ws';

const mockBrowserService = vi.hoisted(() => ({
  getSessionPage: vi.fn(),
  getSessionConfig: vi.fn(),
  on: vi.fn(),
  off: vi.fn(),
  updateSessionActivity: vi.fn(),
  updateActivity: vi.fn(),
  // 本地线（viewer 开发）的 handleEventsConnection 在 setup / tabList 里还会调这两个
  handleConnection: vi.fn(),
  listBrowserTabs: vi.fn(),
}));

vi.mock('../../../machine/browser.service.js', () => ({ browserService: mockBrowserService }));

vi.mock('../../../machine/session_handlers/events-helpers.js', () => ({
  sendNotification: vi.fn(),
  sendConfigSync: vi.fn(),
  sendResponse: vi.fn(),
  sendSessionEndedMessage: vi.fn(),
}));

vi.mock('../../../machine/session_handlers/events-mouse.js', () => ({
  handleMouseEvents: vi.fn(),
  handleNavigate: vi.fn(),
  handleGoBack: vi.fn(),
  handleGoForward: vi.fn(),
  handleReload: vi.fn(),
}));

vi.mock('../../../machine/session_handlers/events-focus.js', () => ({
  handleRawFocusEvent: vi.fn(),
  mapEventType: vi.fn((type: string) => type),
  mapRawEventType: vi.fn((type: string) => type),
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

// viewer 线的 handleIncomingEventMessage 比上游多分发这些模块，全部 mock 掉，
// 让被测对象只依赖 events-handler 自己的串行链逻辑
vi.mock('../../../machine/session_handlers/events-file-ops.js', () => ({
  handleFileUploadStart: vi.fn(),
  handleFileUploadChunk: vi.fn(),
  handleFileList: vi.fn(),
  handleBrowseDir: vi.fn(),
  handleGetThumbnail: vi.fn(),
  handleFileInjectInBrowser: vi.fn(),
  handleInjectFile: vi.fn(),
}));

vi.mock('../../../machine/session_handlers/events-dialog.js', () => ({
  handleDialogRespond: vi.fn(),
}));

vi.mock('../../../machine/session_handlers/events-form.js', () => ({
  handleFileChooserSelect: vi.fn(),
  handleSetFormControl: vi.fn(),
}));

vi.mock('../../../machine/session_handlers/events-page.js', () => ({
  handlePageFind: vi.fn(),
}));

vi.mock('../../../machine/session_handlers/events-downloads.js', () => ({
  handleDownloadContent: vi.fn(),
  handleDownloadList: vi.fn(),
  handleSavePdf: vi.fn(),
}));

vi.mock('../../../machine/session_handlers/events-tab.js', () => ({
  handleTabAction: vi.fn(),
  handlePaste: vi.fn(),
  handleRemoteClipboard: vi.fn(),
}));

vi.mock('../../../machine/session_handlers/page-inject.js', () => ({
  injectFocusinScript: vi.fn(),
  injectMouseTrackingScript: vi.fn(),
}));

import { logger } from '@shared/utils/logger.js';
import { handleMouseEvents, handleReload } from '../../../machine/session_handlers/events-mouse.js';
import { handleEventsConnection } from '../../../machine/session_handlers/events.handler.js';
import { eventProcessing } from '../../../machine/session_handlers/events-handler.js';
import { activeEventConnections } from '../../../machine/session_handlers/events-types.js';
import type { EventConnectionInfo } from '../../../machine/session_handlers/events-types.js';

const mockedHandleMouseEvents = vi.mocked(handleMouseEvents);
const mockedHandleReload = vi.mocked(handleReload);
const SESSION_ID = '550e8400-e29b-41d4-a716-446655440000';

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((res) => {
    resolve = res;
  });
  return { promise, resolve };
}

function makePage() {
  return Object.assign(new EventEmitter(), {
    isClosed: vi.fn(() => false),
    mainFrame: () => ({ url: () => 'https://example.com/' }),
  });
}

function makeWs(): WebSocket {
  const ws = new EventEmitter();
  Object.assign(ws, { readyState: 1, send: vi.fn(), close: vi.fn() });
  return ws as unknown as WebSocket;
}

function emitMessage(ws: WebSocket, payload: unknown): void {
  (ws as unknown as EventEmitter).emit('message', Buffer.from(JSON.stringify(payload)));
}

/**
 * 打点：每条消息的处理函数开始时记 `<名字>:start`，它的 deferred 放行、处理函数返回后记 `<名字>:end`。
 * 断言的是「全部跑完后的先后顺序」，不是「某一刻谁还没出现」。
 */
function makeTracer() {
  const trace: string[] = [];
  const gates: ReturnType<typeof deferred>[] = [];
  /** 第 n 条到达的消息叫 `#${n}`；返回一个被 mock 的处理函数，卡在自己的 deferred 上 */
  const handle = (n: number) => {
    const gate = deferred();
    gates.push(gate);
    trace.push(`#${n}:start`);
    return gate.promise.then(() => {
      trace.push(`#${n}:end`);
    });
  };
  return { trace, gates, handle };
}

/** 等到某个条件成立（vitest 的轮询断言，超时会带着实际值一起失败） */
function until<T>(read: () => T, expected: T): Promise<void> {
  return expect.poll(read, { timeout: 2000 }).toEqual(expected);
}

async function openConnection(): Promise<{ ws: WebSocket; page: EventConnectionInfo['page'] }> {
  const ws = makeWs();
  await handleEventsConnection(ws, SESSION_ID);
  const page = activeEventConnections.get(ws)?.page;
  expect(page).toBeDefined();
  return { ws, page: page as EventConnectionInfo['page'] };
}

beforeEach(() => {
  vi.resetAllMocks();
  mockBrowserService.getSessionPage.mockResolvedValue(makePage());
  mockBrowserService.getSessionConfig.mockReturnValue({ fps: 15 });
  mockBrowserService.listBrowserTabs.mockResolvedValue([]);
});

afterEach(() => {
  // /events 连接上挂着剪贴板轮询（750ms）和活跃度刷新（1000ms）两个 interval，用完必须摘掉，否则进程退不出去
  for (const ws of activeEventConnections.keys()) {
    const conn = activeEventConnections.get(ws);
    clearInterval(conn?._clipboardPollInterval);
    clearInterval(conn?._activityInterval);
    activeEventConnections.delete(ws);
  }
  // 无条件复位：写在循环里时，没有活动连接的用例（断连类）不会执行到，45 秒上限会漏进下一个用例
  eventProcessing.stepTimeoutMs = 45_000;
});

describe('/events 连接上的消息按到达顺序串行处理', () => {
  it('EV-S1: 连发三条消息 → 第 1 条处理完才开始第 2 条，顺序等于到达顺序', async () => {
    const { ws } = await openConnection();
    const { trace, gates, handle } = makeTracer();
    let n = 0;
    mockedHandleReload.mockImplementation(() => handle(++n));

    emitMessage(ws, { type: 'reload' });
    emitMessage(ws, { type: 'reload' });
    emitMessage(ws, { type: 'reload' });

    // 第 1 条没处理完：第 2、3 条都已经到了，但都不能开始
    await until(() => [...trace], ['#1:start']);
    gates[0].resolve();
    await until(() => [...trace], ['#1:start', '#1:end', '#2:start']);
    gates[1].resolve();
    await until(() => [...trace], ['#1:start', '#1:end', '#2:start', '#2:end', '#3:start']);
    gates[2].resolve();
    await until(() => [...trace], ['#1:start', '#1:end', '#2:start', '#2:end', '#3:start', '#3:end']);
  });

  it('EV-S2: 按下没处理完（move + down 还在路上）时，抬起不会开始', async () => {
    const { ws } = await openConnection();
    const { trace, gates, handle } = makeTracer();
    // 第 1 条到达的是 mousedown，第 2 条是 mouseup
    mockedHandleMouseEvents.mockImplementation(() => handle(trace.length === 0 ? 1 : 2));

    emitMessage(ws, { type: 'event', event: { type: 'mousedown', data: { x: 10, y: 20, button: 0 } } });
    emitMessage(ws, { type: 'event', event: { type: 'mouseup', data: { x: 10, y: 20, button: 0 } } });

    // mousedown 的处理函数还没返回：mouseup 不能开始
    await until(() => [...trace], ['#1:start']);
    expect(mockedHandleMouseEvents.mock.calls[0][1]).toEqual({ x: 10, y: 20, button: 0 });

    gates[0].resolve();
    await until(() => [...trace], ['#1:start', '#1:end', '#2:start']);
    gates[1].resolve();
    await until(() => [...trace], ['#1:start', '#1:end', '#2:start', '#2:end']);
  });

  it('EV-S3: 某一条处理抛错 → 记一条 error 日志，后面的消息照常按顺序处理', async () => {
    const { ws, page } = await openConnection();
    const { trace, gates, handle } = makeTracer();
    let n = 0;
    mockedHandleReload.mockImplementation(() => handle(++n));

    emitMessage(ws, { type: 'reload' });
    await until(() => [...trace], ['#1:start']);
    gates[0].resolve();
    await until(() => [...trace], ['#1:start', '#1:end']);

    // 第 2 条：让 page.isClosed 抛错（在 handleIncomingEventMessage 的 try 之外），这条消息处理失败
    const originalIsClosed = page.isClosed;
    let calls = 0;
    page.isClosed = () => {
      calls += 1;
      if (calls === 1) throw new Error('page handle is disposed');
      return originalIsClosed();
    };
    emitMessage(ws, { type: 'reload' });
    emitMessage(ws, { type: 'reload' });

    // 失败的那条没进处理函数（所以没有它的打点），也不挡路：第 3 条照常开始、照常处理完，它是第 2 个进处理函数的
    await until(() => [...trace], ['#1:start', '#1:end', '#2:start']);
    page.isClosed = originalIsClosed;
    gates[1].resolve();
    await until(() => [...trace], ['#1:start', '#1:end', '#2:start', '#2:end']);
    await until(() => vi.mocked(logger.error).mock.calls.length, 1);
    expect(logger.error).toHaveBeenCalledWith(
      `Event processing chain failed for session ${SESSION_ID}:`,
      expect.objectContaining({ message: 'page handle is disposed' })
    );
  });

  it('EV-S4: 每条消息到达时同步刷新活动时间，不排队等前面的消息', async () => {
    const { ws } = await openConnection();
    const { trace, gates, handle } = makeTracer();
    let n = 0;
    mockedHandleReload.mockImplementation(() => handle(++n));

    emitMessage(ws, { type: 'reload' });
    emitMessage(ws, { type: 'reload' });
    emitMessage(ws, { type: 'reload' });

    // 发完立刻断言：三条都到了，三条都刷过（哪怕第 1 条还没处理完）
    expect(mockBrowserService.updateSessionActivity).toHaveBeenCalledTimes(3);
    expect(mockBrowserService.updateActivity).toHaveBeenCalledTimes(3);

    await until(() => [...trace], ['#1:start']);
    gates[0].resolve();
    await until(() => [...trace], ['#1:start', '#1:end', '#2:start']);
    gates[1].resolve();
    await until(() => [...trace], ['#1:start', '#1:end', '#2:start', '#2:end', '#3:start']);
    gates[2].resolve();
    await until(() => [...trace], ['#1:start', '#1:end', '#2:start', '#2:end', '#3:start', '#3:end']);
    // 后面排队的两条开始处理时不会再刷一次（刷过了）
    expect(mockBrowserService.updateSessionActivity).toHaveBeenCalledTimes(3);
    expect(mockBrowserService.updateActivity).toHaveBeenCalledTimes(3);
  });

  it('EV-S5: 某一条处理函数永远不返回 → 到了时间上限就放行，后面的消息照常处理', async () => {
    eventProcessing.stepTimeoutMs = 50;
    const { ws } = await openConnection();
    const { trace, gates, handle } = makeTracer();
    let n = 0;
    mockedHandleReload.mockImplementation(() => handle(++n));

    emitMessage(ws, { type: 'reload' });
    emitMessage(ws, { type: 'reload' });

    // 第 1 条的 deferred 一直不放行：到上限后第 2 条开始
    await until(() => [...trace], ['#1:start', '#2:start']);
    gates[1].resolve();
    await until(() => [...trace], ['#1:start', '#2:start', '#2:end']);
    await until(() => vi.mocked(logger.error).mock.calls.length, 1);
    expect(logger.error).toHaveBeenCalledWith(
      `Event processing chain failed for session ${SESSION_ID}:`,
      expect.objectContaining({ message: `Event step timed out after 50ms for session ${SESSION_ID}` })
    );
  });
});
