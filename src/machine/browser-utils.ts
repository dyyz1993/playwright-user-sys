import fsSync from 'fs';
import path from 'path';
import { FingerprintInjector } from 'fingerprint-injector';
import { BrowserFingerprintWithHeaders, FingerprintGenerator } from 'fingerprint-generator';
import { logger } from '@shared/utils/logger.js';
import type { BrowserOptions } from './types.js';
import { machineEnv } from './config.js';
import { CHROMIUM_LOCK_FILES, CHROMIUM_LOCK_SUBDIRS } from './browser-constants.js';

/**
 * 用户数据根目录：所有会话 profile 都在它下面，关闭会话时只清理这棵树里的目录。
 *
 * 配了 USER_DATA_DIR（绝对路径）就用它；没配时是 <cwd>/data/user-data，和引入这个变量之前逐字节一致——
 * 现有部署升级后路径不能动，否则共享 profile 会被当成一份全新的。
 * 每次调用都读 machineEnv.USER_DATA_DIR，没配时不缓存路径（和以前一样按当时的 cwd 算）。
 */
export function getUserDataRoot(): string {
  return machineEnv.USER_DATA_DIR ?? path.join(process.cwd(), 'data', 'user-data');
}

export function calculateUserDataDir(
  userId: number | undefined,
  sessionId: string,
  sharedUserData: boolean = false
): string {
  const baseDir = getUserDataRoot();

  if (sharedUserData && userId) {
    const sharedDir = path.join(baseDir, String(userId), 'shared');
    logger.info(`使用共享用户数据目录 (userId: ${userId}): ${sharedDir}`);
    return sharedDir;
  } else if (userId) {
    const sessionDir = path.join(baseDir, String(userId), 'sessions', sessionId);
    logger.info(`使用独立用户数据目录 (userId: ${userId}, sessionId: ${sessionId}): ${sessionDir}`);
    return sessionDir;
  } else {
    const sessionDir = path.join(baseDir, 'sessions', sessionId);
    logger.info(`使用兼容模式用户数据目录 (sessionId: ${sessionId}): ${sessionDir}`);
    return sessionDir;
  }
}

export function cleanLockFiles(userDataDir: string): void {
  for (const subDir of CHROMIUM_LOCK_SUBDIRS) {
    const dirPath = subDir ? path.join(userDataDir, subDir) : userDataDir;
    if (!fsSync.existsSync(dirPath)) {
      continue;
    }

    for (const lockFile of CHROMIUM_LOCK_FILES) {
      const lockPath = path.join(dirPath, lockFile);
      try {
        fsSync.lstatSync(lockPath);
        fsSync.rmSync(lockPath, { force: true, recursive: true });
        logger.info(`已清理残留锁文件: ${lockPath}`);
      } catch (error: unknown) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
          continue;
        }
        logger.warn(`清理锁文件失败 (${lockPath}):`, error);
      }
    }
  }
}

export function ensureUserDataDir(userDataDir: string): void {
  try {
    if (!fsSync.existsSync(userDataDir)) {
      fsSync.mkdirSync(userDataDir, { recursive: true });
      logger.info(`已创建用户数据目录: ${userDataDir}`);
    }

    cleanLockFiles(userDataDir);
  } catch (error: unknown) {
    logger.error(`创建用户数据目录失败 (${userDataDir}):`, error);
    throw error;
  }
}

export function generateFingerprint(options: BrowserOptions = {}): BrowserFingerprintWithHeaders | null {
  try {
    if (options.fingerprintOptions?.enabled === false) {
      logger.info('根据配置禁用指纹注入');
      return null;
    }

    const fingerprintGenerator = new FingerprintGenerator({
      devices: options.fingerprintOptions?.devices || ['desktop'],
      operatingSystems: options.fingerprintOptions?.operatingSystems || ['windows', 'macos', 'linux'],
      browsers: options.fingerprintOptions?.browsers || ['chrome', 'firefox', 'safari'],
    });

    const fingerprint = fingerprintGenerator.getFingerprint();
    logger.info(`成功生成浏览器指纹: ${fingerprint.fingerprint.navigator.userAgent}`);

    const viewport = options.viewport || { width: 1280, height: 800 };
    const screen = fingerprint.fingerprint.screen;
    screen.width = viewport.width;
    screen.height = viewport.height;
    screen.availWidth = viewport.width;
    screen.availHeight = viewport.height;
    screen.availTop = 0;
    screen.availLeft = 0;
    screen.innerWidth = viewport.width;
    screen.innerHeight = viewport.height;
    screen.outerWidth = viewport.width;
    screen.outerHeight = viewport.height;
    screen.clientWidth = viewport.width;
    screen.clientHeight = viewport.height;
    screen.devicePixelRatio = 1;

    return fingerprint;
  } catch (error: unknown) {
    logger.error('生成浏览器指纹失败:', error);
    return null;
  }
}

/**
 * 生成 fingerprint-injector 的可注入脚本（浏览器级 addScriptToEvaluateOnNewDocument 用）。
 * 与 applyFingerprintToPage 使用同一指纹对象，保证各级注入幂等一致。
 */
export function getFingerprintInjectableScript(fingerprint: BrowserFingerprintWithHeaders): string {
  const injector = new FingerprintInjector();
  return injector.getInjectableScript(fingerprint);
}

export async function applyFingerprintToPage(
  page: import('puppeteer').Page,
  fingerprint: BrowserFingerprintWithHeaders
): Promise<void> {
  const fingerprintInjector = new FingerprintInjector();
  await fingerprintInjector.attachFingerprintToPuppeteer(
    page as unknown as Parameters<typeof fingerprintInjector.attachFingerprintToPuppeteer>[0],
    fingerprint
  );
  // 兜底：attach 只注册 evaluateOnNewDocument，若当前文档的导航已先提交则裸奔——
  // 同一脚本即时求值补上（幂等）。见 createTargetHandler 的 TIER-101 竞态说明。
  try {
    await page.evaluate(fingerprintInjector.getInjectableScript(fingerprint));
  } catch {
    // 页面可能已跳转/关闭，忽略
  }
}
