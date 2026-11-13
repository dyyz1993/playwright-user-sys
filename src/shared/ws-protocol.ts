export type RequestId = string | number;

export type StreamFramePayload = ArrayBuffer | Uint8Array;

export interface StreamStatsPayload {
  fps?: number;
  kbps?: number;
  renderMs?: number;
  bufferedBytes?: number;
}

export interface StreamStatsMessage {
  type: 'streamStats';
  stats: StreamStatsPayload;
}

export interface StreamAdaptedEvent {
  type: 'streamAdapted';
  config: Record<string, unknown>;
}

export interface StreamEndedEvent {
  type: 'sessionEnded';
  data?: { reason?: string };
}

export type StreamClientMessage = StreamStatsMessage;

export interface ViewerClip {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface ViewerSessionConfig {
  fps?: number;
  quality?: number;
  maxWidth?: number;
  maxHeight?: number;
  clip?: ViewerClip | null;
  touchMode?: string;
  remoteCursor?: boolean;
  remoteCursorPreview?: boolean;
  remoteCursorCalibrated?: boolean;
  interactionMode?: string;
  [key: string]: unknown;
}

export interface CoordinatePayload {
  x: number;
  y: number;
  clickCount?: number;
  button?: string;
}

export interface WheelPayload {
  deltaX: number;
  deltaY: number;
}

export interface KeyEventPayload {
  key: string;
  code?: string;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

export interface NavigationCommand {
  type: 'navigate';
  data: { url: string };
  requestId?: RequestId;
}

export interface SimpleCommand<Type extends string> {
  type: Type;
  requestId?: RequestId;
}

export interface ClickCommand {
  type: 'click';
  data: CoordinatePayload;
  requestId?: RequestId;
}

export interface MouseMoveCommand {
  type: 'mousemove';
  data: CoordinatePayload;
  requestId?: RequestId;
}

export interface WheelCommand {
  type: 'wheel';
  data: WheelPayload;
  requestId?: RequestId;
}

export interface KeyEventCommand {
  type: 'keydown' | 'keyup' | 'event';
  data?: KeyEventPayload;
  event?: { type: 'keyPress'; data: KeyEventPayload };
  requestId?: RequestId;
}

export interface PasteCommand {
  type: 'paste';
  data: { text: string };
  requestId?: RequestId;
}

export interface RemoteClipboardCommand {
  type: 'remoteClipboard';
  data: { mode: 'copy' | 'cut' };
  requestId?: RequestId;
}

export interface UpdateClipCommand {
  type: 'updateClip';
  data: ViewerClip | null;
  requestId?: RequestId;
}

export interface UpdateConfigCommand {
  type: 'updateConfig';
  data: Partial<ViewerSessionConfig>;
  requestId?: RequestId;
}

export interface TabCommand {
  type: 'tab';
  action: 'list' | 'switch' | 'close' | 'create';
  tabId?: string;
  requestId?: RequestId;
}

export type EventsClientMessage =
  | NavigationCommand
  | SimpleCommand<'reload' | 'goBack' | 'goForward'>
  | ClickCommand
  | MouseMoveCommand
  | WheelCommand
  | KeyEventCommand
  | PasteCommand
  | RemoteClipboardCommand
  | UpdateClipCommand
  | UpdateConfigCommand
  | TabCommand;

export interface ViewerResponseData {
  success: boolean;
  error?: string;
  tabs?: ViewerTab[];
  tabId?: string;
  config?: ViewerSessionConfig;
  clip?: ViewerClip;
  [key: string]: unknown;
}

export interface ViewerResponse {
  type: 'response';
  requestType: string;
  requestId?: RequestId;
  data: ViewerResponseData;
}

export interface ViewerTab {
  tabId?: string;
  id?: string;
  url?: string;
  title?: string;
  active?: boolean;
  [key: string]: unknown;
}

export interface TabListEvent {
  type: 'tabList';
  tabs: ViewerTab[];
}

export interface ConfigSyncEvent {
  type: 'configSync';
  config: ViewerSessionConfig;
}

export interface NavigationChangedEvent {
  type: 'navigationChanged';
  event: { url?: string };
}

export interface ClipboardEvent {
  type: 'clipboard';
  event?: { text?: string };
}

export type EventsServerEvent =
  | ViewerResponse
  | TabListEvent
  | ConfigSyncEvent
  | NavigationChangedEvent
  | ClipboardEvent
  | StreamEndedEvent
  | { type: string; event?: Record<string, unknown>; [key: string]: unknown };
