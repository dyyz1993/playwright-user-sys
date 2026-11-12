import { afterEach, describe, expect, it, vi } from 'vitest';
import { RemoteBrowserClient, WebSocketLike } from '../../../sdk/viewer.js';

class FakeWebSocket implements WebSocketLike {
  readyState = 1;
  binaryType?: string;
  sent: string[] = [];
  onopen: ((event?: unknown) => void) | null = null;
  onmessage: ((event: { data: unknown }) => void) | null = null;
  onerror: ((event?: unknown) => void) | null = null;
  onclose: ((event?: { code?: number; reason?: string }) => void) | null = null;

  constructor(public readonly url: string) {}

  send(data: string | ArrayBuffer | Uint8Array): void {
    this.sent.push(typeof data === 'string' ? data : '');
  }

  close(): void {
    this.readyState = 3;
  }
}

function createFactory() {
  const sockets: FakeWebSocket[] = [];
  const factory = (url: string) => {
    const socket = new FakeWebSocket(url);
    sockets.push(socket);
    return socket;
  };
  return { factory, sockets };
}

async function createConnectedClient(requestTimeoutMs = 1_000) {
  const { factory, sockets } = createFactory();
  const client = new RemoteBrowserClient({
    sessionId: 'session-1',
    token: 'secret token',
    baseUrl: 'http://viewer.example.com',
    requestTimeoutMs,
    webSocketFactory: factory,
  });
  const connection = client.connect();
  sockets.forEach((socket) => socket.onopen?.());
  await connection;
  return { client, stream: sockets[0], events: sockets[1] };
}

function respond(socket: FakeWebSocket, payload: unknown): void {
  socket.onmessage?.({ data: JSON.stringify(payload) });
}

afterEach(() => {
  vi.useRealTimers();
});

describe('RemoteBrowserClient', () => {
  it('opens stream and events sockets with token-authenticated URLs', async () => {
    const { client, stream, events } = await createConnectedClient();
    expect(client.status).toBe('connected');
    expect(stream.url).toBe('ws://viewer.example.com/ws/session-1/stream?token=secret+token');
    expect(events.url).toBe('ws://viewer.example.com/ws/session-1/events?token=secret+token');
  });

  it('renders binary stream frames and forwards JSON events', async () => {
    const { client, stream, events } = await createConnectedClient();
    const frames: (ArrayBuffer | Uint8Array)[] = [];
    const eventsReceived: unknown[] = [];
    const removeFrameListener = client.onFrame((frame) => frames.push(frame));
    client.onEvent((event) => eventsReceived.push(event));

    const frame = new Uint8Array([1, 2, 3]);
    stream.onmessage?.({ data: frame });
    respond(events, { type: 'configSync', config: { fps: 20 } });

    expect(frames).toEqual([frame]);
    expect(eventsReceived).toEqual([{ type: 'configSync', config: { fps: 20 } }]);
    removeFrameListener();
    client.close();
  });

  it('sends a click command and resolves its response by requestId', async () => {
    const { client, events } = await createConnectedClient();
    const promise = client.click({ x: 128, y: 64, clickCount: 2 });
    const sent = JSON.parse(events.sent[0]);
    expect(sent).toEqual({ type: 'click', data: { x: 128, y: 64, clickCount: 2 }, requestId: 1 });

    respond(events, {
      type: 'response',
      requestType: 'click',
      requestId: 1,
      data: { success: true },
    });
    await expect(promise).resolves.toEqual({ success: true });
  });

  it('sends keyPress through the nested event envelope', async () => {
    const { client, events } = await createConnectedClient();
    const promise = client.keyPress({ key: 'Enter', shiftKey: true });
    expect(JSON.parse(events.sent[0])).toEqual({
      type: 'event',
      event: { type: 'keyPress', data: { key: 'Enter', shiftKey: true } },
      requestId: 1,
    });

    respond(events, { type: 'response', requestType: 'event', requestId: 1, data: { success: true } });
    await expect(promise).resolves.toEqual({ success: true });
  });

  it('keeps concurrent responses attached to their own request', async () => {
    const { client, events } = await createConnectedClient();
    const navigation = client.navigate('https://example.com/');
    const tabs = client.listTabs();

    respond(events, {
      type: 'response',
      requestType: 'tab',
      requestId: 2,
      data: { success: true, tabs: [{ tabId: 'tab-1', url: 'https://example.com/' }] },
    });
    respond(events, {
      type: 'response',
      requestType: 'navigate',
      requestId: 1,
      data: { success: true },
    });

    await expect(navigation).resolves.toEqual({ success: true });
    await expect(tabs).resolves.toEqual([{ tabId: 'tab-1', url: 'https://example.com/' }]);
  });

  it('rejects structured failures and removes pending requests', async () => {
    const { client, events } = await createConnectedClient();
    const promise = client.paste('你好');

    respond(events, {
      type: 'response',
      requestType: 'paste',
      requestId: 1,
      data: { success: false, error: '焦点不可输入' },
    });

    await expect(promise).rejects.toMatchObject({
      name: 'ViewerRequestFailure',
      requestType: 'paste',
      requestId: 1,
      message: '焦点不可输入',
    });
  });

  it('rejects requests after the configured timeout', async () => {
    vi.useFakeTimers();
    const { client } = await createConnectedClient(50);
    const promise = client.reload();
    const assertion = expect(promise).rejects.toMatchObject({
      requestType: 'reload',
      message: 'Request reload timed out after 50ms',
    });
    vi.advanceTimersByTime(51);
    await assertion;
    vi.useRealTimers();
  });

  it('rejects pending requests when the client closes', async () => {
    const { client, events } = await createConnectedClient();
    const promise = client.updateConfig({ fps: 12 });
    client.close();

    await expect(promise).rejects.toMatchObject({ message: 'RemoteBrowserClient closed' });
    expect(events.readyState).toBe(3);
  });
});
