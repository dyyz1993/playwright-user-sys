import { Page } from 'puppeteer-core';
import fs from 'fs/promises';
import path from 'path';
import { v4 as uuidv4 } from 'uuid';
import { CONFIG, machineEnv } from '../config.js';
import { logger } from '@shared/utils/logger.js';
import { clampScreenshotSize } from '../utils/screenshot-size.js';

export interface ScreenshotContext {
  getSessionPage(sessionId: string): Promise<Page | null>;
  emit(event: string | symbol, ...args: unknown[]): boolean;
  /** 是否云端会话（经 CDP 连第三方云浏览器）：云端到网关的下行链路慢，截图改 WebP 压字节 */
  isRemoteSession(sessionId: string): boolean;
}

export async function takeScreenshot(
  ctx: ScreenshotContext,
  sessionId: string,
  onResult: (screenshotUrl: string) => void
): Promise<string | undefined> {
  try {
    const isRemoteSession = ctx.isRemoteSession(sessionId);
    const screenshotDir = path.join(CONFIG.dataDir, 'screenshots');
    await fs.mkdir(screenshotDir, { recursive: true });
    const extension = isRemoteSession ? 'webp' : 'jpeg';
    const filename = `${sessionId}-${uuidv4()}.${extension}`;
    const filePath = path.join(screenshotDir, filename);
    const screenshotUrl = `/screenshots/${filename}`;
    const page = await ctx.getSessionPage(sessionId);
    if (page) {
      const viewport = page.viewport();
      // 尺寸不缩（clip 只兜超大视口）：自动化会按截图上的坐标去点页面，不能缩小
      const screenshotOptions: {
        type: 'jpeg' | 'webp';
        quality: number;
        clip?: { x: number; y: number; width: number; height: number };
      } = isRemoteSession
        ? // 云端会话：WebP + 配置的质量（REMOTE_SCREENSHOT_QUALITY，默认 50）。
          // 实测云端链路下行只有几 KB/s，jpeg80 一张 61KB 要 11 秒，WebP 同尺寸字节约一半
          { type: 'webp', quality: machineEnv.REMOTE_SCREENSHOT_QUALITY }
        : // 本地会话：维持原样（jpeg 80）
          { type: 'jpeg', quality: 80 };
      if (viewport) {
        const clamped = clampScreenshotSize(viewport.width, viewport.height);
        if (clamped.width !== viewport.width || clamped.height !== viewport.height) {
          screenshotOptions.clip = { x: 0, y: 0, width: clamped.width, height: clamped.height };
          logger.info(
            `截图尺寸已限制 (sessionId: ${sessionId}): ${viewport.width}x${viewport.height} -> ${clamped.width}x${clamped.height}`
          );
        }
      }
      const buffer = await page.screenshot(screenshotOptions);
      await fs.writeFile(filePath, buffer);
      logger.info(`截图已保存 (sessionId: ${sessionId}): ${filePath} (${(buffer.length / 1024).toFixed(1)}KB)`);
    } else {
      // 页面未就绪的占位图：本地 / 云端都是这个 1×1 GIF，只有文件名后缀跟着会话类型走
      const placeholder = Buffer.from([
        0x47, 0x49, 0x46, 0x38, 0x39, 0x61, 0x01, 0x00, 0x01, 0x00, 0x80, 0x00, 0x00, 0xff, 0xff, 0xff, 0x00, 0x00,
        0x00, 0x21, 0xf9, 0x04, 0x01, 0x00, 0x00, 0x00, 0x00, 0x2c, 0x00, 0x00, 0x00, 0x00, 0x01, 0x00, 0x01, 0x00,
        0x00, 0x02, 0x02, 0x44, 0x01, 0x00, 0x3b,
      ]);
      await fs.writeFile(filePath, placeholder);
      logger.warn(`页面未就绪，写入占位图 (sessionId: ${sessionId})`);
    }
    onResult(screenshotUrl);
    ctx.emit('sessionScreenshot', sessionId, screenshotUrl);
    return screenshotUrl;
  } catch (error: unknown) {
    logger.error(`截图失败 (sessionId: ${sessionId}):`, error);
    return undefined;
  }
}
