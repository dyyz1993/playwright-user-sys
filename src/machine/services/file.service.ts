import fs from 'fs/promises';
import fsSync from 'fs';
import path from 'path';
import crypto from 'crypto';
import { execFile } from 'child_process';
import { logger } from '@shared/utils/logger.js';
import { STORAGE_CONFIG } from '../../config/storage.config.js';
import { isPathInsideRoots, safeFileIdSchema, safeSessionIdSchema } from '../schemas/file.schema.js';
import { CONFIG } from '../config.js';
import { getUserDataRoot } from '../browser-utils.js';
import { orphanUserDataMaxAgeHours } from './storage-usage.service.js';

const DEFAULT_TEMP_DIR = 'data/temp';
const DEFAULT_SCREENSHOT_DIR = path.join('data', 'screenshots');
const DEFAULT_MAX_FILE_SIZE = 100 * 1024 * 1024; // 100MB
const DEFAULT_MAX_AGE_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * 由 dataDir 推导上传临时目录和截图目录（都跟着 DATA_DIR 走）。
 *
 * 默认实例必须和以前写死的相对路径逐字节一致：storeFile 返回的 machine_file_path 会原样回给客户端，
 * 客户端再拿它调注入接口，管理端那边按 `data/temp` 前缀放行。所以 dataDir 在工作目录里面时
 * （DATA_DIR 未配置，或者配的就是 <cwd>/data）仍返回相对的 `data/temp`，只有 dataDir 在工作目录之外才用绝对路径。
 */
export function fileDirsFromDataDir(dataDir: string): { tempDir: string; screenshotDir: string } {
  const absoluteTempDir = path.join(dataDir, 'temp');
  const relative = path.relative(process.cwd(), absoluteTempDir);
  const insideCwd = relative !== '' && !relative.startsWith('..') && !path.isAbsolute(relative);
  return {
    tempDir: insideCwd ? relative : absoluteTempDir,
    screenshotDir: path.join(dataDir, 'screenshots'),
  };
}

export class FileService {
  private tempDir: string;
  private screenshotDir: string;
  /** 孤儿 profile 清理扫描的根目录；不传就用 getUserDataRoot()（profile 实际所在的位置） */
  private userDataRoot: string | undefined;
  private maxFileSize: number;

  constructor(options?: { tempDir?: string; maxFileSize?: number; screenshotDir?: string; userDataRoot?: string }) {
    this.tempDir = options?.tempDir ?? DEFAULT_TEMP_DIR;
    this.screenshotDir = options?.screenshotDir ?? DEFAULT_SCREENSHOT_DIR;
    this.userDataRoot = options?.userDataRoot;
    this.maxFileSize = options?.maxFileSize ?? DEFAULT_MAX_FILE_SIZE;
  }

  async storeChunk(sessionId: string, fileId: string, chunkData: Buffer, chunkIndex: number): Promise<void> {
    assertSafeIds(sessionId, fileId);
    const dir = path.join(this.tempDir, sessionId, fileId);
    await fs.mkdir(dir, { recursive: true });
    const chunkPath = path.join(dir, `${String(chunkIndex).padStart(6, '0')}.chunk`);
    await fs.writeFile(chunkPath, chunkData);
  }

  async completeFile(sessionId: string, fileId: string, filename: string): Promise<string> {
    assertSafeIds(sessionId, fileId);
    const dir = path.join(this.tempDir, sessionId, fileId);
    const finalDir = path.join(this.tempDir, sessionId);
    await fs.mkdir(finalDir, { recursive: true });

    const safeName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${path.basename(filename)}`;
    const finalPath = path.join(finalDir, safeName);

    const chunks = await fs.readdir(dir);
    chunks.sort();

    const writeStream = fsSync.createWriteStream(finalPath);
    for (const chunkFile of chunks) {
      const chunkPath = path.join(dir, chunkFile);
      const data = await fs.readFile(chunkPath);
      writeStream.write(data);
      await fs.unlink(chunkPath).catch((err) => logger.debug('清理临时文件失败', { chunkPath, error: err.message }));
    }

    return new Promise((resolve, reject) => {
      writeStream.end(() => {
        fs.rm(dir, { recursive: true }).catch((err) => logger.debug('清理目录失败', { dir, error: err.message }));
        resolve(finalPath);
      });
      writeStream.on('error', reject);
    });
  }

  async downloadFromUrl(
    sessionId: string,
    url: string,
    options?: { filename?: string; timeout?: number }
  ): Promise<{ filePath: string; size: number }> {
    assertSafeIds(sessionId);
    await this.checkDiskSpace(500 * 1024 * 1024);

    const parsedUrl = new URL(url);
    if (!['http:', 'https:'].includes(parsedUrl.protocol)) {
      throw new Error(`不支持的协议: ${parsedUrl.protocol}`);
    }

    const hostname = parsedUrl.hostname.toLowerCase();
    const blockedPatterns = ['localhost', '127.0.0.1', '0.0.0.0', '::1', '169.254.169.254', 'metadata.google.internal'];
    const blockedPrefixes = [
      '10.',
      '172.16.',
      '172.17.',
      '172.18.',
      '172.19.',
      '172.2',
      '172.30.',
      '172.31.',
      '192.168.',
    ];
    const blockedSuffixes = ['.internal', '.local', '.localhost'];

    if (blockedPatterns.includes(hostname)) {
      throw new Error(`不允许下载内网地址: ${hostname}`);
    }
    if (blockedPrefixes.some((prefix) => hostname.startsWith(prefix))) {
      throw new Error(`不允许下载内网地址: ${hostname}`);
    }
    if (blockedSuffixes.some((suffix) => hostname.endsWith(suffix))) {
      throw new Error(`不允许下载内网地址: ${hostname}`);
    }

    const finalDir = path.join(this.tempDir, sessionId);
    await fs.mkdir(finalDir, { recursive: true });

    const filename = options?.filename || path.basename(parsedUrl.pathname) || `download-${Date.now()}`;
    const safeName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${path.basename(filename)}`;
    const filePath = path.join(finalDir, safeName);

    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), options?.timeout ?? 60000);

    try {
      const response = await fetch(url, { signal: controller.signal });
      if (!response.ok) {
        throw new Error(`下载失败: HTTP ${response.status} ${response.statusText}`);
      }

      const contentLength = parseInt(response.headers.get('content-length') || '0', 10);
      if (contentLength > this.maxFileSize) {
        throw new Error(`文件大小 ${contentLength} 超过限制 ${this.maxFileSize}`);
      }

      const arrayBuffer = await response.arrayBuffer();
      const buffer = Buffer.from(arrayBuffer);

      if (buffer.length > this.maxFileSize) {
        throw new Error(`文件大小 ${buffer.length} 超过限制 ${this.maxFileSize}`);
      }

      await fs.writeFile(filePath, buffer);
      return { filePath, size: buffer.length };
    } finally {
      clearTimeout(timeoutId);
    }
  }

  async storeFile(
    sessionId: string,
    filename: string,
    data: Buffer
  ): Promise<{ filePath: string; originalName: string; machineFilePath?: string; realPath?: string }> {
    assertSafeIds(sessionId);
    await this.checkDiskSpace(500 * 1024 * 1024);

    if (data.length > this.maxFileSize) {
      throw new Error(`文件大小 ${data.length} 超过限制 ${this.maxFileSize}`);
    }

    const finalDir = path.join(this.tempDir, sessionId);
    await fs.mkdir(finalDir, { recursive: true });

    const safeName = `${Date.now()}-${crypto.randomBytes(4).toString('hex')}-${path.basename(filename)}`;
    const filePath = path.join(finalDir, safeName);
    await fs.writeFile(filePath, data);

    const originalPath = path.join(finalDir, path.basename(filename));
    if (originalPath !== filePath) {
      try {
        await fs.unlink(originalPath);
      } catch {
        /* ignore */
      }
      await fs.symlink(path.resolve(filePath), originalPath);
      return {
        filePath: originalPath,
        originalName: path.basename(filename),
        machineFilePath: originalPath,
        realPath: filePath,
      };
    }

    return { filePath, originalName: path.basename(filename) };
  }

  async cleanupSessionFiles(sessionId: string): Promise<void> {
    // 这里是递归删除，session id 必须先过格式校验再拼路径
    assertSafeIds(sessionId);
    const sessionDir = path.join(this.tempDir, sessionId);
    try {
      await fs.rm(sessionDir, { recursive: true });
      logger.info(`已清理会话临时文件: ${sessionId}`);
    } catch (error: unknown) {
      const err = error as Error & { code?: string };
      if (err.code !== 'ENOENT') {
        logger.warn(`清理会话临时文件失败: ${sessionId}`, error);
      }
    }
  }

  async cleanupExpiredFiles(maxAgeMs?: number): Promise<number> {
    const age = maxAgeMs ?? DEFAULT_MAX_AGE_MS;
    const cutoff = Date.now() - age;
    let cleanedCount = 0;

    try {
      const entries = await fs.readdir(this.tempDir, { withFileTypes: true });
      for (const entry of entries) {
        if (entry.isDirectory()) {
          const dirPath = path.join(this.tempDir, entry.name);
          const stat = await fs.stat(dirPath);
          if (stat.mtimeMs < cutoff) {
            await fs.rm(dirPath, { recursive: true });
            cleanedCount++;
          }
        }
      }
    } catch (error: unknown) {
      const err = error as Error & { code?: string };
      if (err.code !== 'ENOENT') {
        logger.warn('清理过期临时文件失败:', error);
      }
    }

    return cleanedCount;
  }

  /**
   * 清理过期的截图文件
   * 扫描截图目录（默认实例是 <DATA_DIR>/screenshots，即截图实际写入、HTTP 对外提供的目录），
   * 删除 mtime 超过 maxAgeDays 天的文件
   */
  async cleanupOldScreenshots(maxAgeDays?: number): Promise<number> {
    const days = maxAgeDays ?? STORAGE_CONFIG.SCREENSHOT_MAX_AGE_DAYS;
    const cutoff = Date.now() - days * 24 * 60 * 60 * 1000;
    let cleanedCount = 0;

    try {
      const screenshotDir = this.screenshotDir;
      const entries = await fs.readdir(screenshotDir);
      for (const entry of entries) {
        const filePath = path.join(screenshotDir, entry);
        const stat = await fs.stat(filePath);
        if (stat.isFile() && stat.mtimeMs < cutoff) {
          await fs.unlink(filePath);
          cleanedCount++;
        }
      }
    } catch (error: unknown) {
      const err = error as Error & { code?: string };
      if (err.code !== 'ENOENT') {
        logger.warn('清理过期截图失败:', error);
      }
    }

    return cleanedCount;
  }

  /**
   * 清理孤儿 user-data 目录（因进程崩溃残留的会话目录）
   * 扫描每个用户目录下的会话子目录，
   * 删除不在活跃会话列表且 mtime 超过 maxAgeHours 小时的目录
   *
   * profile 实际落在 getUserDataRoot() 下面（USER_DATA_DIR 管它，不是 DATA_DIR），所以按它扫描；
   * 构造时传了 userDataRoot 的以传入的为准。
   * 保留时间默认读环境变量 ORPHAN_USERDATA_MAX_AGE_HOURS（不设 6 小时，B-09 之前是常量 24）。
   *
   * @param activeSessionDirs 当前内存中活跃会话的 userDataDir 集合（绝对路径）
   */
  async cleanupOrphanUserData(activeSessionDirs: Set<string>, maxAgeHours?: number): Promise<number> {
    const hours = maxAgeHours ?? orphanUserDataMaxAgeHours();
    const cutoff = Date.now() - hours * 60 * 60 * 1000;
    let cleanedCount = 0;

    // 归一化活跃目录为绝对路径，便于比较
    const activeAbsDirs = new Set([...activeSessionDirs].map((d) => path.resolve(d)));

    try {
      const userDataRoot = this.userDataRoot ?? getUserDataRoot();
      // 遍历用户数据根目录下每个用户目录
      const userDirs = await fs.readdir(userDataRoot, { withFileTypes: true });
      for (const userDir of userDirs) {
        if (!userDir.isDirectory()) continue;

        // 兼容模式：<root>/sessions/<sessionId>（无 userId），session 直接在此目录下
        if (userDir.name === 'sessions') {
          await this.cleanOrphanSessionsInDir(
            path.join(userDataRoot, 'sessions'),
            activeAbsDirs,
            cutoff,
            () => cleanedCount++
          );
          continue;
        }

        // 标准模式：<root>/<userId>/sessions/<sessionId>
        const sessionsBase = path.join(userDataRoot, userDir.name, 'sessions');
        await this.cleanOrphanSessionsInDir(sessionsBase, activeAbsDirs, cutoff, () => cleanedCount++);
      }
    } catch (error: unknown) {
      const err = error as Error & { code?: string };
      if (err.code !== 'ENOENT') {
        logger.warn('清理孤儿 user-data 失败:', error);
      }
    }

    return cleanedCount;
  }

  /**
   * 扫描指定目录下的 session 子目录，删除孤儿+过期的目录
   */
  private async cleanOrphanSessionsInDir(
    dir: string,
    activeAbsDirs: Set<string>,
    cutoff: number,
    onClean: () => void
  ): Promise<void> {
    let entries: fsSync.Dirent[];
    try {
      entries = await fs.readdir(dir, { withFileTypes: true });
    } catch {
      return; // 目录不存在，跳过
    }

    for (const entry of entries) {
      if (!entry.isDirectory()) continue;
      const sessionDir = path.join(dir, entry.name);
      const absSessionDir = path.resolve(sessionDir);

      // 跳过正在运行的会话
      if (activeAbsDirs.has(absSessionDir)) continue;

      try {
        const stat = await fs.stat(sessionDir);
        if (stat.mtimeMs < cutoff) {
          await fs.rm(sessionDir, { recursive: true, force: true });
          onClean();
        }
      } catch {
        // 单个目录失败不影响其他
      }
    }
  }

  /** 当前用的目录（启动日志用） */
  getDirs(): { tempDir: string; screenshotDir: string } {
    return { tempDir: this.tempDir, screenshotDir: this.screenshotDir };
  }

  validateFilePath(filePath: string): boolean {
    // 用根目录包含性判断代替字符串前缀：`/data/temp-evil/x` 以前会被 `/data/temp` 前缀放行
    return isPathInsideRoots(filePath, [this.tempDir]);
  }

  private async checkDiskSpace(minRequiredBytes: number): Promise<void> {
    try {
      const output = await new Promise<string>((resolve, reject) => {
        execFile('df', ['-k', '.'], { encoding: 'utf8' }, (err, stdout) => {
          if (err) reject(err);
          else resolve(stdout);
        });
      });
      const lines = output.trim().split('\n');
      const parts = lines[1].split(/\s+/);
      const availableKB = parseInt(parts[3], 10);
      const availableBytes = availableKB * 1024;

      if (availableBytes < minRequiredBytes) {
        throw new Error(
          `磁盘空间不足: 可用 ${Math.round(availableBytes / 1024 / 1024)}MB，需要至少 ${Math.round(minRequiredBytes / 1024 / 1024)}MB`
        );
      }
    } catch (error: unknown) {
      if (error instanceof Error && error.message.includes('磁盘空间不足')) {
        throw error;
      }
    }
  }
}

/** session id / file id 会被拼进路径（cleanupSessionFiles 还会递归删除），格式不对直接拒绝 */
function assertSafeIds(sessionId: string, fileId?: string): void {
  safeSessionIdSchema.parse(sessionId);
  if (fileId !== undefined) {
    safeFileIdSchema.parse(fileId);
  }
}

// 默认实例：目录跟随 DATA_DIR（未配置时和以前的 data/temp、data/screenshots 是同一个地方，路径字符串也不变）
const defaultFileDirs = fileDirsFromDataDir(CONFIG.dataDir);
export const fileService = new FileService({
  tempDir: defaultFileDirs.tempDir,
  screenshotDir: defaultFileDirs.screenshotDir,
});
