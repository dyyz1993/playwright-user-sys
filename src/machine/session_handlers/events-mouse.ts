import { WebSocket } from 'ws';
import { Page, Frame } from 'puppeteer-core';
import { browserService } from '../browser.service.js';
import { logger } from '@shared/utils/logger.js';
import { sendResponse } from './events-helpers.js';
import type { KeyInput, MouseEventData } from './events-types.js';
import type { NavigateMessage } from '../schemas/ws-events.schema.js';

const pressedMouseButtons = new WeakMap<Page, Set<string>>();
const pressedKeyboardKeys = new WeakMap<Page, Set<KeyInput>>();
type RawMouseCdpSession = { send(command: string, input?: Record<string, unknown>): Promise<unknown> };

const mouseCdpSessions = new WeakMap<Page, RawMouseCdpSession>();

/**
 * 接受 'left' / 'middle' / 'right'（chrome-viewer），或浏览器 MouseEvent.button 的数字 0 / 1 / 2
 * （browser-viewer.js 直接透传 e.button）；其它情况一律当左键
 */
function normalizeMouseButton(button: string | number | undefined): 'left' | 'right' | 'middle' {
  if (button === 'right' || button === 2) return 'right';
  if (button === 'middle' || button === 1) return 'middle';
  return 'left';
}

function markMouseButton(page: Page, button: string, pressed: boolean): void {
  let buttons = pressedMouseButtons.get(page);
  if (!buttons) {
    buttons = new Set();
    pressedMouseButtons.set(page, buttons);
  }
  if (pressed) {
    buttons.add(button);
  } else {
    buttons.delete(button);
  }
}

async function pressKeyboardModifier(page: Page, key: KeyInput): Promise<void> {
  let keys = pressedKeyboardKeys.get(page);
  if (!keys) {
    keys = new Set();
    pressedKeyboardKeys.set(page, keys);
  }
  if (keys.has(key)) return;
  await page.keyboard.down(key);
  keys.add(key);
}

/**
 * chrome-viewer 的 Ctrl+A / Ctrl+C / Ctrl+X 带的是 ctrlKey（viewer 的 keyPress(key, modifiers)）。
 * 原来直接 press(key)，修饰键被丢掉，远程收到的是裸按键（Ctrl+A 变成往输入框里打了一个 a）。
 */
async function pressKeyWithModifiers(page: Page, key: KeyInput, data: MouseEventData): Promise<void> {
  const held: Array<[boolean, KeyInput]> = [
    [Boolean(data.altKey), 'Alt'],
    [Boolean(data.ctrlKey || data.metaKey), 'Control'],
    [Boolean(data.shiftKey), 'Shift'],
    [Boolean(data.metaKey), 'Meta'],
  ];
  for (const [pressed, modifier] of held) {
    if (pressed) await pressKeyboardModifier(page, modifier);
  }
  try {
    await page.keyboard.press(key);
  } finally {
    for (const [pressed, modifier] of [...held].reverse()) {
      if (pressed) await releaseKeyboardModifier(page, modifier);
    }
  }
}

async function releaseKeyboardModifier(page: Page, key: KeyInput): Promise<void> {
  const keys = pressedKeyboardKeys.get(page);
  if (!keys?.has(key)) return;
  await page.keyboard.up(key);
  keys.delete(key);
}

function mouseModifierMask(data: MouseEventData): number {
  return (
    (data.altKey ? 1 : 0) + (data.ctrlKey || data.metaKey ? 2 : 0) + (data.metaKey ? 4 : 0) + (data.shiftKey ? 8 : 0)
  );
}

async function dispatchPointerEdge(
  page: Page,
  type: 'mousePressed' | 'mouseReleased',
  data: MouseEventData,
  x: number,
  y: number
): Promise<void> {
  const clickCount = Math.max(1, Number(data.clickCount) || 1);
  const usesNativeMouse =
    normalizeMouseButton(data.button) === 'left' &&
    clickCount === 1 &&
    !data.ctrlKey &&
    !data.shiftKey &&
    !data.altKey &&
    !data.metaKey;
  if (usesNativeMouse) {
    if (type === 'mousePressed') {
      await page.mouse.move(x, y, { steps: 1 });
      await page.mouse.down({ clickCount });
    } else {
      await page.mouse.move(x, y, { steps: 1 });
      await page.mouse.up({ clickCount });
    }
    return;
  }
  await dispatchRawMouseEvent(page, type, data, x, y);
}

async function rawMouseCdpSession(page: Page): Promise<RawMouseCdpSession> {
  let cdp: RawMouseCdpSession | undefined = mouseCdpSessions.get(page);
  if (!cdp) {
    cdp = (await page.createCDPSession()) as unknown as RawMouseCdpSession;
    mouseCdpSessions.set(page, cdp);
  }
  return cdp;
}

async function dispatchRawMouseEvent(
  page: Page,
  type: 'mousePressed' | 'mouseReleased',
  data: MouseEventData,
  x: number,
  y: number
): Promise<void> {
  const cdp = await rawMouseCdpSession(page);
  const button = normalizeMouseButton(data.button);
  await cdp.send('Input.dispatchMouseEvent', {
    type,
    x,
    y,
    button,
    buttons: type === 'mousePressed' ? (button === 'left' ? 1 : button === 'right' ? 2 : 4) : 0,
    clickCount: Math.max(1, Number(data.clickCount) || 1),
    modifiers: mouseModifierMask(data),
  });
}

export async function handleMouseEvents(
  eventType: string,
  data: MouseEventData,
  page: Page,
  ws: WebSocket,
  sessionId: string,
  requestType: string,
  requestId?: string | number
): Promise<boolean> {
  try {
    switch (eventType) {
      case 'input': {
        let targetContext: Page | Frame = page;
        const { selector, frameSelector, value, replace } = data;
        if (!selector && value) {
          await page.keyboard.type(value, { delay: 50 });
          sendResponse(ws, requestType, { success: true }, requestId);
          return true;
        }
        // 下面几处失败都回一条带 requestId 的响应：chrome-viewer 的输入是等回包的，
        // 不回的话文本其实已经打进去了，界面上却在 8 秒后报"超时"
        if (!selector) {
          sendResponse(ws, requestType, { success: false, error: 'input 需要 value 或 selector' }, requestId);
          return false;
        }

        if (frameSelector) {
          const iframeHandle = await page
            .waitForSelector(frameSelector, { visible: true, timeout: 5000 })
            .catch((error: unknown) => {
              logger.error(`Failed to find iframe for session ${sessionId}:`, error);
              return null;
            });
          if (!iframeHandle) {
            sendResponse(ws, requestType, { success: false, error: `找不到 iframe: ${frameSelector}` }, requestId);
            return false;
          }
          targetContext = (await iframeHandle.contentFrame())!;
        }

        try {
          await targetContext.waitForSelector(selector, {
            timeout: 5000,
          });

          if (replace) {
            await targetContext.evaluate(
              (sel: string, val: string) => {
                const input = document.querySelector(sel) as HTMLInputElement | HTMLTextAreaElement;
                if (input) {
                  input.focus();
                  input.select();
                  if (val) {
                    if (document.queryCommandSupported('insertText')) {
                      document.execCommand('insertText', false, val);
                    } else {
                      input.value = val;
                    }
                  } else {
                    if (document.queryCommandSupported('delete')) {
                      document.execCommand('delete');
                    } else {
                      input.value = '';
                    }
                  }
                  input.dispatchEvent(new Event('input', { bubbles: true }));
                  input.dispatchEvent(new Event('change', { bubbles: true }));
                }
              },
              selector,
              value ?? ''
            );
          } else {
            await targetContext.focus(selector);
            await targetContext.evaluate((sel: string) => {
              const input = document.querySelector(sel) as HTMLInputElement | HTMLTextAreaElement;
              if (input) input.value = '';
              input.dispatchEvent(new Event('input', { bubbles: true }));
            }, selector);
            await targetContext.type(selector, value ?? '', { delay: 30 + Math.random() * 50 });
          }

          logger.info(`Successfully filled input for session ${sessionId}`);
          sendResponse(ws, requestType, { success: true }, requestId);
          return true;
        } catch (fillError: unknown) {
          logger.error(`Failed to fill input for session ${sessionId} (${selector}):`, fillError);
          sendResponse(
            ws,
            requestType,
            {
              success: false,
              error: (fillError as Error).message,
            },
            requestId
          );
          return false;
        }
      }
      case 'mouseWheel':
        logger.debug('mouseWheel', data);
        const wheelCoords = browserService.getTransformedCoordinates(sessionId, data.x ?? 0, data.y ?? 0);
        if (!wheelCoords) throw new Error('Cannot get transformed coordinates');
        // 滚轮事件很密，和按下 / 抬起共用同一个 CDP session；每个事件新建一个的话只增不减
        const wheelCdp = await rawMouseCdpSession(page);
        await wheelCdp.send('Input.dispatchMouseEvent', {
          type: 'mouseWheel',
          x: wheelCoords.tx,
          y: wheelCoords.ty,
          deltaX: Number(data.deltaX) || 0,
          deltaY: Number(data.deltaY) || 0,
          modifiers: mouseModifierMask(data),
        });
        return true;

      case 'contextMenu': {
        const { x = 0, y = 0 } = data;
        const coords = browserService.getTransformedCoordinates(sessionId, x, y);
        if (coords) {
          await dispatchRawMouseEvent(page, 'mousePressed', { ...data, button: 'right' }, coords.tx, coords.ty);
          await dispatchRawMouseEvent(page, 'mouseReleased', { ...data, button: 'right' }, coords.tx, coords.ty);
        }
        return true;
      }

      case 'mouseClick':
      case 'mouseMove':
      case 'mouseDown':
      case 'mouseUp':
      case 'keyDown':
      case 'keyUp':
      case 'keyPress':
        try {
          let coords: { tx: number; ty: number } | null = null;
          if (['mouseClick', 'mouseMove', 'mouseDown', 'mouseUp'].includes(eventType)) {
            logger.debug(`Mouse event data: ${JSON.stringify(data)}`);
            coords = browserService.getTransformedCoordinates(sessionId, data.x ?? 0, data.y ?? 0);
            if (!coords) throw new Error('Cannot get transformed coordinates');
          }
          logger.debug(eventType, `Coords: ${JSON.stringify(coords)}`);

          switch (eventType) {
            case 'mouseMove':
              if (!coords) throw new Error('Coordinates required for mouseMove');
              await page.mouse.move(coords.tx, coords.ty, { steps: 1 });
              break;
            case 'mouseDown':
              if (!coords) throw new Error(`Coordinates required for ${eventType}`);
              const mouseButton = normalizeMouseButton(data.button);
              if (!pressedMouseButtons.get(page)?.has(mouseButton)) {
                await dispatchPointerEdge(page, 'mousePressed', data, coords.tx, coords.ty);
                markMouseButton(page, mouseButton, true);
              }
              break;
            case 'mouseUp':
              try {
                await dispatchPointerEdge(page, 'mouseReleased', data, coords?.tx ?? 0, coords?.ty ?? 0);
              } catch (error: unknown) {
                if (!(error as Error).message.includes('not pressed')) throw error;
              } finally {
                markMouseButton(page, normalizeMouseButton(data.button), false);
              }
              break;
            case 'mouseClick':
              if (!coords) throw new Error('Coordinates required for click');
              await dispatchPointerEdge(page, 'mousePressed', data, coords.tx, coords.ty);
              await dispatchPointerEdge(page, 'mouseReleased', data, coords.tx, coords.ty);
              break;

            case 'keyDown':
              if (data.key) {
                if (data.ctrlKey || data.metaKey) await pressKeyboardModifier(page, 'Control');
                if (data.shiftKey) await pressKeyboardModifier(page, 'Shift');
                if (data.altKey) await pressKeyboardModifier(page, 'Alt');
                await page.keyboard.down(data.key as KeyInput);
                let keys = pressedKeyboardKeys.get(page);
                if (!keys) {
                  keys = new Set();
                  pressedKeyboardKeys.set(page, keys);
                }
                keys.add(data.key as KeyInput);
              }
              break;
            case 'keyUp':
              if (data.key) {
                await page.keyboard.up(data.key as KeyInput);
                pressedKeyboardKeys.get(page)?.delete(data.key as KeyInput);
                if (data.altKey) await releaseKeyboardModifier(page, 'Alt');
                if (data.shiftKey) await releaseKeyboardModifier(page, 'Shift');
                if (data.ctrlKey || data.metaKey) await releaseKeyboardModifier(page, 'Control');
              }
              break;
            case 'keyPress':
              if (data.key) await pressKeyWithModifiers(page, data.key as KeyInput, data);
              break;
            default:
              logger.warn(`Unhandled event type in touchpad mode: ${eventType}`);
              break;
          }
          if (eventType !== 'mouseMove' || requestId !== undefined) {
            sendResponse(ws, requestType, { success: true }, requestId);
          }
          return true;
        } catch (simError: unknown) {
          logger.error(`Failed to handle event ${eventType} for session ${sessionId}:`, simError);
          sendResponse(
            ws,
            requestType,
            {
              success: false,
              error: (simError as Error).message,
            },
            requestId
          );
          return false;
        }
    }
    return false;
  } catch (error: unknown) {
    logger.error(`Failed to handle mouse event for session ${sessionId}:`, error);
    sendResponse(
      ws,
      requestType,
      {
        success: false,
        error: (error as Error).message,
      },
      requestId
    );
    return false;
  }
}

export async function handleNavigate(
  ws: WebSocket,
  sessionId: string,
  page: Page,
  data: NavigateMessage,
  requestType: string,
  requestId?: string | number
): Promise<void> {
  const { NAVIGATION_TIMEOUT, PAGE_LOAD_TIMEOUT } = await import('./events-types.js');
  try {
    if (data?.action) {
      switch (data.action) {
        case 'goBack':
          await page.goBack({ waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT });
          break;
        case 'goForward':
          await page.goForward({ waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT });
          break;
        case 'reload':
          await page.reload({ waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT });
          break;
      }
      logger.info(`Navigate action ${data.action} for session ${sessionId}`);
    } else {
      logger.info(`Navigating page for session ${sessionId} to ${data.url}`);
      await page.goto(data.url as string, {
        waitUntil: 'domcontentloaded',
        timeout: PAGE_LOAD_TIMEOUT,
      });
    }
    sendResponse(ws, requestType, { success: true }, requestId);
  } catch (gotoError: unknown) {
    logger.error(`Failed navigate for ${sessionId}:`, gotoError);
    sendResponse(
      ws,
      requestType,
      {
        success: false,
        error: (gotoError as Error).message,
      },
      requestId
    );
  }
}

export async function handleGoBack(
  ws: WebSocket,
  page: Page,
  requestType: string,
  requestId?: string | number
): Promise<void> {
  const { NAVIGATION_TIMEOUT } = await import('./events-types.js');
  try {
    await page.goBack({ waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT });
    sendResponse(ws, requestType, { success: true }, requestId);
  } catch (backError: unknown) {
    sendResponse(ws, requestType, { success: false, error: (backError as Error).message }, requestId);
  }
}

export async function handleGoForward(
  ws: WebSocket,
  page: Page,
  requestType: string,
  requestId?: string | number
): Promise<void> {
  const { NAVIGATION_TIMEOUT } = await import('./events-types.js');
  try {
    await page.goForward({ waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT });
    sendResponse(ws, requestType, { success: true }, requestId);
  } catch (fwdError: unknown) {
    sendResponse(ws, requestType, { success: false, error: (fwdError as Error).message }, requestId);
  }
}

export async function handleReload(
  ws: WebSocket,
  page: Page,
  requestType: string,
  requestId?: string | number
): Promise<void> {
  const { NAVIGATION_TIMEOUT } = await import('./events-types.js');
  try {
    await page.reload({ waitUntil: 'domcontentloaded', timeout: NAVIGATION_TIMEOUT });
    sendResponse(ws, requestType, { success: true }, requestId);
  } catch (reloadError: unknown) {
    sendResponse(ws, requestType, { success: false, error: (reloadError as Error).message }, requestId);
  }
}
