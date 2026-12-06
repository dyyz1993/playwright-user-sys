import { WebSocket } from 'ws';
import { SessionConfig } from '../browser.service.js';
import { Page, Frame } from 'puppeteer-core';

type KeyInput = Parameters<Page['keyboard']['press']>[0];

export { type KeyInput };

export const NAVIGATION_TIMEOUT = 15_000;
export const PAGE_LOAD_TIMEOUT = 30_000;

declare global {
  interface Window {
    _mouseTrackingInjected?: boolean;
    updateMousePosition?: (_x: number, _y: number, _viewportWidth: number, _viewportHeight: number) => void;
    _focusListenerAttached?: boolean;
    _emitFocusEvent?: () => void;
    __fileInputClickEvent?: { timestamp: number; accept: string | null; multiple: boolean } | null | undefined;
    __clipboardContent?: string;
  }
}

export interface EventConnectionInfo {
  page: Page;
  sessionId: string;
  config: SessionConfig;
  listeners: {
    pageCloseHandler?: (_closedPage?: Page) => void;
    pageCrashHandler?: () => void;
    frameNavigatedHandler?: (_frame: Frame) => void;
    configUpdateListener?: (_sessionId: string, _newConfig: SessionConfig) => void;
    tabSwitchedListener?: (_sessionId: string, _newPage: Page) => void;
    tabListChangedListener?: (_sessionId: string) => void;
    cursorCalibrationFailedListener?: (_sessionId: string, _data: { reason: string }) => void;
    rawFocusHandler?: () => void;
    focusListenerAttached?: boolean;
  };
  _clipboardPollInterval?: NodeJS.Timeout;
  _activityInterval?: NodeJS.Timeout;
}

/** `tab` 消息：action / tabId 可能来自顶层，也可能来自 data；create 是 viewer 新增的"新建标签页" */
export interface TabActionData {
  action?: 'list' | 'switch' | 'close' | 'create';
  tabId?: string;
}

export interface MouseEventData {
  selector?: string;
  frameSelector?: string;
  value?: string;
  replace?: boolean;
  deltaX?: number;
  deltaY?: number;
  tx?: number;
  ty?: number;
  x?: number;
  y?: number;
  /** 'left' / 'middle' / 'right'，或浏览器 MouseEvent.button 的数字 0 / 1 / 2（browser-viewer.js 直接透传） */
  button?: string | number;
  key?: string;
  code?: string;
  type?: string;
  clickCount?: number;
  ctrlKey?: boolean;
  shiftKey?: boolean;
  altKey?: boolean;
  metaKey?: boolean;
}

export const activeEventConnections = new Map<WebSocket, EventConnectionInfo>();
