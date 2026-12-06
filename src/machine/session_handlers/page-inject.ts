import type { Page } from 'puppeteer-core';

import { logger } from '@shared/utils/logger.js';
import { sessionFocusEmitter } from '../utils.js';
import { focusBridgeName, focusinListenerScript } from '../page-init-scripts.js';

export async function injectFocusinScript(sessionId: string, page: Page): Promise<void> {
  await page.evaluateOnNewDocument(focusinListenerScript(sessionId));
  logger.info(`Persistent focus listener script injected for session ${sessionId}.`);

  await exposeFocusBridge(sessionId, page);
}

/**
 * 在页面上暴露焦点桥：页面 focusin → window[bridgeName]() → Node 侧 sessionFocusEmitter。
 * 监听器脚本见 page-init-scripts.focusinListenerScript，两边的函数名由 focusBridgeName 统一。
 */
export async function exposeFocusBridge(sessionId: string, page: Page): Promise<void> {
  const dynamicFunctionName = focusBridgeName(sessionId);

  try {
    await page.exposeFunction(dynamicFunctionName, () => {
      logger.info(`Raw focus event triggered via bridge for session ${sessionId}`);
      sessionFocusEmitter.emit(`rawFocusEvent:${sessionId}`);
    });
    logger.info(`Dynamic focus bridge '${dynamicFunctionName}' exposed for session ${sessionId}.`);
  } catch (exposeError: unknown) {
    const msg = exposeError instanceof Error ? exposeError.message : String(exposeError);
    if (msg.includes('already exists')) {
      logger.warn(`Dynamic bridge function '${dynamicFunctionName}' likely already exposed for session ${sessionId}.`);
    } else {
      throw exposeError;
    }
  }
}

let mouseTrackingScriptVersion = 0;

export async function injectMouseTrackingScript(page: Page, enabled = false): Promise<void> {
  try {
    mouseTrackingScriptVersion++;
    const scriptVersion = mouseTrackingScriptVersion;

    await page
      .evaluateOnNewDocument(
        (cursorEnabled: boolean, version: number) => {
          const knownVersion =
            (window as unknown as { __remoteCursorScriptVersion?: number }).__remoteCursorScriptVersion ?? 0;
          if (version < knownVersion) return;
          (window as unknown as { __remoteCursorScriptVersion?: number }).__remoteCursorScriptVersion = version;

          const existingCursor = document.getElementById('remote-cursor-pointer');
          if (existingCursor) {
            existingCursor.remove();
          }
          if (!cursorEnabled) return;

          const cursor = document.createElement('div');
          cursor.id = 'remote-cursor-pointer';
          cursor.style.position = 'fixed';
          cursor.style.width = '10px';
          cursor.style.height = '10px';
          cursor.style.borderRadius = '50%';
          cursor.style.border = '2px solid rgba(0,120,255,0.8)';
          cursor.style.backgroundColor = 'rgba(0,120,255,0.3)';
          cursor.style.transform = 'translate(-50%, -50%)';
          cursor.style.zIndex = '9999999';
          cursor.style.pointerEvents = 'none';
          cursor.style.display = 'none';

          if (document.readyState === 'loading') {
            document.addEventListener('DOMContentLoaded', () => {
              document.body.appendChild(cursor);
            });
          } else {
            document.body.appendChild(cursor);
          }

          document.addEventListener('mousemove', function (e: MouseEvent) {
            const cssX = e.clientX;
            const cssY = e.clientY;

            cursor.style.left = `${cssX}px`;
            cursor.style.top = `${cssY}px`;
            cursor.style.display = 'block';
          });
        },
        enabled,
        scriptVersion
      )
      .catch((error: unknown) => {
        logger.error('injectMouseTrackingScript error:', error);
      });

    await page
      .evaluate(
        (cursorEnabled: boolean, version: number) => {
          const remoteWindow = window as unknown as { __remoteCursorScriptVersion?: number };
          if (version < (remoteWindow.__remoteCursorScriptVersion ?? 0)) return;
          remoteWindow.__remoteCursorScriptVersion = version;

          document.getElementById('remote-cursor-pointer')?.remove();
          if (!cursorEnabled) return;

          const cursor = document.createElement('div');
          cursor.id = 'remote-cursor-pointer';
          cursor.style.cssText =
            'position:fixed;width:10px;height:10px;border-radius:50%;border:2px solid rgba(0,120,255,0.8);background:rgba(0,120,255,0.3);transform:translate(-50%, -50%);z-index:9999999;pointer-events:none;display:none';
          document.body.appendChild(cursor);
          document.addEventListener('mousemove', function (e: MouseEvent) {
            cursor.style.left = `${e.clientX}px`;
            cursor.style.top = `${e.clientY}px`;
            cursor.style.display = 'block';
          });
        },
        enabled,
        scriptVersion
      )
      .catch((error: unknown) => {
        logger.debug('Skip current-document remote cursor injection:', (error as Error).message);
      });
  } catch (error: unknown) {
    logger.error(`Failed to inject mouse tracking script for :`, error);
  }
}
