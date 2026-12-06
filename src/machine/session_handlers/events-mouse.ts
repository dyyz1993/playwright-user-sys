import { WebSocket } from 'ws';
import { Page, Frame } from 'puppeteer-core';
import { browserService } from '../browser.service.js';
import { logger } from '@shared/utils/logger.js';
import { sendResponse } from './events-helpers.js';
import type { KeyInput, MouseEventData } from './events-types.js';
import type { NavigateMessage } from '../schemas/ws-events.schema.js';

const pressedMouseButtons = new WeakMap<Page, Set<string>>();
const pressedKeyboardKeys = new WeakMap<Page, Set<KeyInput>>();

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

async function releaseKeyboardModifier(page: Page, key: KeyInput): Promise<void> {
  const keys = pressedKeyboardKeys.get(page);
  if (!keys?.has(key)) return;
  await page.keyboard.up(key);
  keys.delete(key);
}

/**
 * 把消息里的修饰键标志拼成 Puppeteer 组合键（Control/Shift/Alt + 按键）。
 * 无修饰键时返回 null，由调用方决定按 down/up 还是直接 press。
 */
function joinWithModifiers(data: MouseEventData, key: string): string | null {
  const parts: string[] = [];
  if (data.ctrlKey || data.metaKey) parts.push('Control');
  if (data.shiftKey) parts.push('Shift');
  if (data.altKey) parts.push('Alt');
  if (parts.length === 0) return null;
  parts.push(key);
  return parts.join('+');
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
        logger.info('mouseWheel', data);
        await page.mouse.wheel({
          deltaX: data.deltaX,
          deltaY: data.deltaY,
        });
        return true;

      case 'contextMenu': {
        const { x = 0, y = 0 } = data;
        const coords = browserService.getTransformedCoordinates(sessionId, x, y);
        if (coords) {
          await page.mouse.click(coords.tx, coords.ty, { button: 'right' });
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
              await page.mouse.move(coords.tx, coords.ty, { steps: 1 });
              if (!pressedMouseButtons.get(page)?.has('left')) {
                try {
                  await page.mouse.down();
                  markMouseButton(page, 'left', true);
                } catch (error: unknown) {
                  if (!(error as Error).message.includes('already pressed')) throw error;
                  markMouseButton(page, 'left', true);
                }
              }
              break;
            case 'mouseUp':
              try {
                await page.mouse.up();
              } catch (error: unknown) {
                if (!(error as Error).message.includes('not pressed')) throw error;
                markMouseButton(page, 'left', false);
              } finally {
                markMouseButton(page, 'left', false);
              }
              break;
            case 'mouseClick':
              if (!coords) throw new Error('Coordinates required for click');
              await page.mouse
                .click(coords.tx, coords.ty, {
                  clickCount: data.clickCount || 1,
                })
                .catch((error: unknown) => {
                  logger.error(`Failed to click for session ${sessionId}:`, error);
                });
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
              if (data.key) {
                const combo = joinWithModifiers(data, data.key);
                await page.keyboard.press((combo ?? data.key) as KeyInput);
              }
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
