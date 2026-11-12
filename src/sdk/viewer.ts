import type {
  CoordinatePayload,
  EventsClientMessage,
  EventsServerEvent,
  KeyEventPayload,
  RequestId,
  StreamFramePayload,
  StreamStatsPayload,
  ViewerClip,
  ViewerResponse,
  ViewerResponseData,
  ViewerSessionConfig,
  ViewerTab,
  WheelPayload,
} from '../shared/ws-protocol.js';

export interface WebSocketLike {
  readyState: number;
  binaryType?: string;
  bufferedAmount?: number;
  send(data: string | ArrayBuffer | Uint8Array, options?: unknown, callback?: (error?: Error) => void): void;
  close(code?: number, reason?: string): void;
  onopen: ((event?: unknown) => void) | null;
  onmessage: ((event: { data: unknown }) => void) | null;
  onerror: ((event?: unknown) => void) | null;
  onclose: ((event?: { code?: number; reason?: string }) => void) | null;
}

export type WebSocketFactory = (url: string) => WebSocketLike;

export interface RemoteBrowserClientOptions {
  sessionId: string;
  token: string;
  baseUrl?: string;
  streamUrl?: string;
  eventsUrl?: string;
  requestTimeoutMs?: number;
  webSocketFactory?: WebSocketFactory;
}

export type ViewerClientStatus = 'connecting' | 'connected' | 'closed';

export interface ViewerRequestError extends Error {
  requestType: string;
  requestId?: RequestId;
  data?: ViewerResponseData;
}

interface PendingRequest {
  requestType: string;
  requestId: RequestId;
  resolve: (data: ViewerResponseData) => void;
  reject: (error: ViewerRequestError) => void;
  timer: ReturnType<typeof setTimeout>;
}

export class ViewerRequestFailure extends Error implements ViewerRequestError {
  readonly requestType: string;
  readonly requestId?: RequestId;
  readonly data?: ViewerResponseData;

  constructor(message: string, requestType: string, requestId?: RequestId, data?: ViewerResponseData) {
    super(message);
    this.name = 'ViewerRequestFailure';
    this.requestType = requestType;
    this.requestId = requestId;
    this.data = data;
  }
}

export class RemoteBrowserClient {
  private readonly sessionId: string;
  private readonly token: string;
  private readonly baseUrl?: string;
  private readonly streamUrl?: string;
  private readonly eventsUrl?: string;
  private readonly requestTimeoutMs: number;
  private readonly webSocketFactory: WebSocketFactory;
  private readonly pendingRequests = new Map<string, PendingRequest>();
  private readonly frameCallbacks = new Set<(frame: StreamFramePayload) => void>();
  private readonly eventCallbacks = new Set<(event: EventsServerEvent) => void>();
  private readonly statusCallbacks = new Set<(status: ViewerClientStatus) => void>();
  private readonly closeCallbacks = new Set<() => void>();
  private streamSocket: WebSocketLike | null = null;
  private eventsSocket: WebSocketLike | null = null;
  private closed = false;
  private nextRequestId = 0;

  constructor(options: RemoteBrowserClientOptions) {
    this.sessionId = options.sessionId;
    this.token = options.token;
    this.baseUrl = options.baseUrl;
    this.streamUrl = options.streamUrl;
    this.eventsUrl = options.eventsUrl;
    this.requestTimeoutMs = options.requestTimeoutMs ?? 10_000;
    this.webSocketFactory = options.webSocketFactory ?? RemoteBrowserClient.defaultWebSocketFactory;
  }

  get status(): ViewerClientStatus {
    if (this.closed) return 'closed';
    return this.streamSocket && this.eventsSocket ? 'connected' : 'connecting';
  }

  onFrame(callback: (frame: StreamFramePayload) => void): () => void {
    this.frameCallbacks.add(callback);
    return () => this.frameCallbacks.delete(callback);
  }

  onEvent(callback: (event: EventsServerEvent) => void): () => void {
    this.eventCallbacks.add(callback);
    return () => this.eventCallbacks.delete(callback);
  }

  onStatus(callback: (status: ViewerClientStatus) => void): () => void {
    this.statusCallbacks.add(callback);
    return () => this.statusCallbacks.delete(callback);
  }

  onClose(callback: () => void): () => void {
    this.closeCallbacks.add(callback);
    return () => this.closeCallbacks.delete(callback);
  }

  async connect(): Promise<void> {
    if (this.streamSocket || this.eventsSocket) return;
    if (this.closed) throw new Error('RemoteBrowserClient is closed');

    this.emitStatus('connecting');
    const [streamSocket, eventsSocket] = await Promise.all([
      this.openSocket(this.buildUrl('stream', this.streamUrl)),
      this.openSocket(this.buildUrl('events', this.eventsUrl)),
    ]);

    if (this.closed) {
      streamSocket.close();
      eventsSocket.close();
      throw new Error('RemoteBrowserClient is closed');
    }

    this.streamSocket = streamSocket;
    this.eventsSocket = eventsSocket;
    this.emitStatus('connected');
  }

  navigate(url: string): Promise<ViewerResponseData> {
    return this.request({ type: 'navigate', data: { url } });
  }

  reload(): Promise<ViewerResponseData> {
    return this.request({ type: 'reload' });
  }

  goBack(): Promise<ViewerResponseData> {
    return this.request({ type: 'goBack' });
  }

  goForward(): Promise<ViewerResponseData> {
    return this.request({ type: 'goForward' });
  }

  click(coordinates: CoordinatePayload): Promise<ViewerResponseData> {
    return this.request({ type: 'click', data: coordinates });
  }

  mousemove(coordinates: CoordinatePayload): Promise<ViewerResponseData> {
    return this.request({ type: 'mousemove', data: coordinates });
  }

  wheel(scroll: WheelPayload): Promise<ViewerResponseData> {
    return this.request({ type: 'wheel', data: scroll });
  }

  keyDown(keyEvent: KeyEventPayload): Promise<ViewerResponseData> {
    return this.request({ type: 'keydown', data: keyEvent });
  }

  keyUp(keyEvent: KeyEventPayload): Promise<ViewerResponseData> {
    return this.request({ type: 'keyup', data: keyEvent });
  }

  keyPress(keyEvent: KeyEventPayload): Promise<ViewerResponseData> {
    return this.request({ type: 'event', event: { type: 'keyPress', data: keyEvent } });
  }

  keyEvent(action: 'down' | 'up' | 'press', keyEvent: KeyEventPayload): Promise<ViewerResponseData> {
    if (action === 'down') return this.keyDown(keyEvent);
    if (action === 'up') return this.keyUp(keyEvent);
    return this.keyPress(keyEvent);
  }

  paste(text: string): Promise<ViewerResponseData> {
    return this.request({ type: 'paste', data: { text } });
  }

  updateConfig(config: Partial<ViewerSessionConfig>): Promise<ViewerResponseData> {
    return this.request({ type: 'updateConfig', data: config });
  }

  updateClip(clip: ViewerClip | null): Promise<ViewerResponseData> {
    return this.request({ type: 'updateClip', data: clip });
  }

  async listTabs(): Promise<ViewerTab[]> {
    const response = await this.request({ type: 'tab', action: 'list' });
    return response.tabs ?? [];
  }

  switchTab(tabId: string): Promise<ViewerResponseData> {
    return this.request({ type: 'tab', action: 'switch', tabId });
  }

  closeTab(tabId: string): Promise<ViewerResponseData> {
    return this.request({ type: 'tab', action: 'close', tabId });
  }

  createTab(): Promise<ViewerResponseData> {
    return this.request({ type: 'tab', action: 'create' });
  }

  sendStreamStats(stats: StreamStatsPayload): void {
    this.sendToSocket(this.streamSocket, JSON.stringify({ type: 'streamStats', stats }));
  }

  sendEvent(message: EventsClientMessage): void {
    this.sendToSocket(this.eventsSocket, JSON.stringify(message));
  }

  async request(message: EventsClientMessage): Promise<ViewerResponseData> {
    const socket = this.eventsSocket;
    if (!socket) throw new Error('RemoteBrowserClient is not connected');

    const requestId = ++this.nextRequestId;
    let resolvePromise: PendingRequest['resolve'];
    let rejectPromise: PendingRequest['reject'];
    const promise = new Promise<ViewerResponseData>((resolve, reject) => {
      resolvePromise = resolve;
      rejectPromise = reject;
    });
    const timer = setTimeout(() => {
      this.rejectRequest(requestId, `Request ${message.type} timed out after ${this.requestTimeoutMs}ms`);
    }, this.requestTimeoutMs);

    this.pendingRequests.set(String(requestId), {
      requestType: message.type,
      requestId,
      resolve: resolvePromise!,
      reject: rejectPromise!,
      timer,
    });

    try {
      this.sendToSocket(socket, JSON.stringify({ ...message, requestId }));
    } catch (error) {
      this.rejectRequest(requestId, error instanceof Error ? error.message : 'Failed to send request');
    }

    return promise;
  }

  close(code?: number, reason?: string): void {
    if (this.closed) return;
    this.closed = true;
    this.clearPendingRequests('RemoteBrowserClient closed');
    this.streamSocket?.close(code, reason);
    this.eventsSocket?.close(code, reason);
    this.streamSocket = null;
    this.eventsSocket = null;
    this.emitStatus('closed');
    for (const callback of [...this.closeCallbacks]) callback();
  }

  private static defaultWebSocketFactory(url: string): WebSocketLike {
    const WebSocketConstructor = globalThis.WebSocket as (new (url: string) => WebSocketLike) | undefined;
    if (!WebSocketConstructor) {
      throw new Error('No global WebSocket implementation found; pass webSocketFactory');
    }
    return new WebSocketConstructor(url);
  }

  private buildUrl(channel: 'stream' | 'events', explicitUrl?: string): string {
    if (explicitUrl) {
      const url = new URL(explicitUrl);
      url.searchParams.set('token', this.token);
      return url.toString();
    }

    const baseUrl = this.baseUrl || 'http://localhost:3000';
    const url = new URL(`/ws/${encodeURIComponent(this.sessionId)}/${channel}`, baseUrl);
    url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:';
    url.searchParams.set('token', this.token);
    return url.toString();
  }

  private openSocket(url: string): Promise<WebSocketLike> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const socket = this.webSocketFactory(url);
      socket.binaryType = 'arraybuffer';

      socket.onopen = () => {
        if (!settled) {
          settled = true;
          resolve(socket);
        }
      };
      socket.onerror = () => {
        if (!settled) {
          settled = true;
          reject(new Error(`Failed to open ${url}`));
        }
      };
      socket.onmessage = (event) => this.handleSocketMessage(event.data);
      socket.onclose = () => {
        if (!settled) {
          settled = true;
          reject(new Error(`Connection closed before opening ${url}`));
        }
      };
    });
  }

  private handleSocketMessage(data: unknown): void {
    if (typeof data === 'string') {
      this.handleEventMessage(data);
      return;
    }
    if (data instanceof ArrayBuffer || data instanceof Uint8Array) {
      for (const callback of [...this.frameCallbacks]) callback(data);
    }
  }

  private handleEventMessage(raw: string): void {
    let parsed: EventsServerEvent;
    try {
      parsed = JSON.parse(raw) as EventsServerEvent;
    } catch {
      return;
    }

    for (const callback of [...this.eventCallbacks]) callback(parsed);
    if (parsed.type === 'response') this.resolveResponse(parsed as ViewerResponse);
  }

  private resolveResponse(response: ViewerResponse): void {
    if (response.requestId !== undefined) {
      const pending = this.pendingRequests.get(String(response.requestId));
      if (!pending) return;
      this.completeRequest(pending, response);
      return;
    }

    const pending = [...this.pendingRequests.values()].find((entry) => entry.requestType === response.requestType);
    if (pending) this.completeRequest(pending, response);
  }

  private completeRequest(pending: PendingRequest, response: ViewerResponse): void {
    this.pendingRequests.delete(String(pending.requestId));
    clearTimeout(pending.timer);
    if (response.data?.success) {
      pending.resolve(response.data);
      return;
    }
    pending.reject(
      new ViewerRequestFailure(
        response.data?.error || `Request ${pending.requestType} failed`,
        pending.requestType,
        pending.requestId,
        response.data
      )
    );
  }

  private rejectRequest(requestId: RequestId, message: string): void {
    const pending = this.pendingRequests.get(String(requestId));
    if (!pending) return;
    this.pendingRequests.delete(String(requestId));
    clearTimeout(pending.timer);
    pending.reject(new ViewerRequestFailure(message, pending.requestType, pending.requestId));
  }

  private clearPendingRequests(message: string): void {
    for (const requestId of [...this.pendingRequests.keys()]) {
      this.rejectRequest(requestId, message);
    }
  }

  private sendToSocket(socket: WebSocketLike | null, data: string): void {
    if (!socket) throw new Error('RemoteBrowserClient is not connected');
    socket.send(data);
  }

  private emitStatus(status: ViewerClientStatus): void {
    for (const callback of [...this.statusCallbacks]) callback(status);
  }
}
