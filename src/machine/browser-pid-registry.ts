import fsSync from 'fs';
import path from 'path';
import { execFileSync } from 'child_process';
import { logger } from '@shared/utils/logger.js';
import { CONFIG } from './config.js';
import { getUserDataRoot } from './browser-utils.js';
import { resolvePathInsideRoots } from './grpc/launch-request.schema.js';

/**
 * 浏览器 pid 登记表（#93）
 *
 * 机器端被 kill -9 / OOM / 崩溃后，它启动的 Chrome 不会跟着退出，而是被过继给系统进程继续跑；
 * 新起的机器端不认识这些浏览器，没有任何一方会再去关它们。这里在浏览器启动成功后立刻把
 * 「会话 → 浏览器 pid」写进 <dataDir>/run/browser-pids/<sessionId>.json，正常关闭时删除；
 * 机器端下次启动时扫描这个目录，把「所属机器端已经不在了」的浏览器按 pid 清理掉。
 *
 * 红线：只允许对通过了「owner 已死 + 数据目录在用户数据根内 + 命令行里就是这个 profile」
 * 三重校验的单个 pid 发 SIGKILL，绝不按进程名结束进程。
 */

/** session id 会被拼进文件路径：和 gRPC 入口的约束保持一致 */
const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;

/** 发出 SIGKILL 后等待进程退出的轮询间隔 / 最长等待 */
const EXIT_POLL_INTERVAL_MS = 100;
const EXIT_WAIT_MAX_MS = 3000;

export interface BrowserPidRecord {
  /** 浏览器主进程 pid */
  pid: number;
  /** 启动它的机器端进程 pid */
  ownerPid: number;
  /** 浏览器的用户数据目录（关闭会话时按它核对命令行） */
  userDataDir: string;
  /** 写入时间（毫秒时间戳） */
  recordedAt: number;
}

export interface OrphanCleanupStats {
  /** 已发 SIGKILL 清理掉的浏览器 */
  killed: number;
  /** 进程还在但不能确认是这个 profile 的浏览器（pid 被复用 / 目录不在数据根内等），没有动 */
  skipped: number;
  /** 浏览器进程早已退出，只是清掉了过期的 pid 文件 */
  removed: number;
}

/** 进程操作抽象：单元测试注入假实现，不探测、不结束任何真实进程 */
export interface ProcessProbe {
  /** 进程是否存在 */
  isProcessAlive(pid: number): boolean;
  /** 进程的命令行；读不到返回空串 */
  readProcessCommandLine(pid: number): string;
  /** 对单个 pid 发 SIGKILL */
  killProcess(pid: number): void;
  /** 等待若干毫秒 */
  wait(ms: number): Promise<void>;
}

function isErrno(error: unknown, code: string): boolean {
  return typeof error === 'object' && error !== null && (error as NodeJS.ErrnoException).code === code;
}

export const defaultProcessProbe: ProcessProbe = {
  // 信号 0 只做权限 / 存在性探测，不会真的发信号：ESRCH 才是不存在，EPERM 说明存在但属于别的用户
  isProcessAlive: (pid: number): boolean => {
    try {
      process.kill(pid, 0);
      return true;
    } catch (error: unknown) {
      if (isErrno(error, 'ESRCH')) {
        return false;
      }
      if (isErrno(error, 'EPERM')) {
        return true;
      }
      logger.warn(`探测进程是否存在时出错 (pid: ${pid}):`, error);
      // 探测失败按「存在」处理：宁可漏清理，也不在不确定的情况下动手
      return true;
    }
  },
  readProcessCommandLine: (pid: number): string => {
    try {
      // -ww：不按终端宽度截断命令行
      return execFileSync('ps', ['-ww', '-o', 'command=', '-p', String(pid)], {
        encoding: 'utf-8',
        timeout: 5000,
      }).trim();
    } catch (error: unknown) {
      // 进程在读命令行前刚好退出时 ps 返回非 0
      logger.debug(`读取进程命令行失败 (pid: ${pid}):`, (error as Error)?.message);
      return '';
    }
  },
  killProcess: (pid: number): void => {
    process.kill(pid, 'SIGKILL');
  },
  wait: (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms)),
};

export interface CleanupOrphanBrowsersOptions {
  /** 进程操作实现，缺省用真实的 process.kill / ps */
  probe?: Partial<ProcessProbe>;
  /** 发出 SIGKILL 后等待进程退出的最长时间（毫秒） */
  exitTimeoutMs?: number;
}

/** pid 登记目录：<dataDir>/run/browser-pids */
export function getBrowserPidDir(): string {
  return path.join(CONFIG.dataDir, 'run', 'browser-pids');
}

function isSafeSessionId(sessionId: string): boolean {
  return SESSION_ID_PATTERN.test(sessionId);
}

function pidFilePath(sessionId: string): string {
  // 调用前都过了 SESSION_ID_PATTERN 校验，这里不会再拼出目录外的路径
  return path.join(getBrowserPidDir(), `${sessionId}.json`);
}

/**
 * 登记会话的浏览器 pid。写入失败只打 warn，不能让浏览器启动失败。
 * @returns 是否成功写入
 */
export function recordBrowserPid(sessionId: string, pid: number | undefined, userDataDir: string): boolean {
  if (!isSafeSessionId(sessionId)) {
    logger.warn(`sessionId 不合法，不登记浏览器 pid (sessionId: ${JSON.stringify(sessionId)})`);
    return false;
  }
  if (!Number.isInteger(pid) || !pid || pid <= 1) {
    logger.warn(`拿不到浏览器进程 pid，跳过登记 (sessionId: ${sessionId}, pid: ${String(pid)})`);
    return false;
  }
  const record: BrowserPidRecord = { pid, ownerPid: process.pid, userDataDir, recordedAt: Date.now() };
  try {
    fsSync.mkdirSync(getBrowserPidDir(), { recursive: true });
    fsSync.writeFileSync(pidFilePath(sessionId), JSON.stringify(record), 'utf-8');
    return true;
  } catch (error: unknown) {
    logger.warn(`登记浏览器 pid 失败 (sessionId: ${sessionId}, pid: ${pid}):`, error);
    return false;
  }
}

/** 删除会话的 pid 登记（不存在时静默返回） */
export function removeBrowserPid(sessionId: string): void {
  if (!isSafeSessionId(sessionId)) {
    return;
  }
  try {
    fsSync.rmSync(pidFilePath(sessionId), { force: true });
  } catch (error: unknown) {
    logger.warn(`删除浏览器 pid 登记失败 (sessionId: ${sessionId}):`, error);
  }
}

function parseRecord(raw: string): BrowserPidRecord | null {
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof parsed !== 'object' || parsed === null) {
    return null;
  }
  const candidate = parsed as Partial<BrowserPidRecord>;
  const isPositiveInt = (value: unknown): value is number =>
    typeof value === 'number' && Number.isInteger(value) && value > 0;
  if (!isPositiveInt(candidate.pid) || !isPositiveInt(candidate.ownerPid)) {
    return null;
  }
  if (typeof candidate.userDataDir !== 'string' || candidate.userDataDir.trim() === '') {
    return null;
  }
  return {
    pid: candidate.pid,
    ownerPid: candidate.ownerPid,
    userDataDir: candidate.userDataDir,
    recordedAt: typeof candidate.recordedAt === 'number' ? candidate.recordedAt : 0,
  };
}

/** 等待被 SIGKILL 的进程退出；超时返回 false */
async function waitForExit(probe: ProcessProbe, pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    await probe.wait(EXIT_POLL_INTERVAL_MS);
    if (!probe.isProcessAlive(pid)) {
      return true;
    }
    if (Date.now() >= deadline) {
      return false;
    }
  }
}

/**
 * 机器端启动时清理「上次进程遗留的浏览器」：扫描 pid 登记目录里的每个文件，
 * owner 进程还在的（兄弟机器端实例 / 同进程 restart）一律不动；owner 已死的，
 * 只在能确认 pid 就是这个 profile 的浏览器时才 SIGKILL。
 */
export async function cleanupOrphanBrowsers(options: CleanupOrphanBrowsersOptions = {}): Promise<OrphanCleanupStats> {
  const probe: ProcessProbe = { ...defaultProcessProbe, ...options.probe };
  const exitTimeoutMs = options.exitTimeoutMs ?? EXIT_WAIT_MAX_MS;
  const stats: OrphanCleanupStats = { killed: 0, skipped: 0, removed: 0 };

  const pidDir = getBrowserPidDir();
  if (!fsSync.existsSync(pidDir)) {
    return stats;
  }

  let entries: string[];
  try {
    entries = fsSync.readdirSync(pidDir);
  } catch (error: unknown) {
    logger.warn(`读取浏览器 pid 登记目录失败 (${pidDir}):`, error);
    return stats;
  }

  for (const entry of entries.sort()) {
    const match = /^([A-Za-z0-9_-]{1,128})\.json$/.exec(entry);
    if (!match) {
      continue;
    }
    const sessionId = match[1];
    const filePath = path.join(pidDir, entry);
    const dropFile = (): void => {
      try {
        fsSync.rmSync(filePath, { force: true });
      } catch (error: unknown) {
        logger.warn(`删除浏览器 pid 登记失败 (${filePath}):`, error);
      }
    };

    let raw: string;
    try {
      raw = fsSync.readFileSync(filePath, 'utf-8');
    } catch (error: unknown) {
      logger.warn(`读取浏览器 pid 登记失败 (${filePath}):`, error);
      continue;
    }
    const record = parseRecord(raw);
    if (!record) {
      logger.warn(`浏览器 pid 登记文件已损坏，直接删除 (${filePath})`);
      dropFile();
      continue;
    }

    // owner 还活着：同一个数据目录有兄弟机器端实例（或同进程内 restart）在管这个浏览器，不碰
    if (probe.isProcessAlive(record.ownerPid)) {
      logger.info(
        `浏览器 pid 登记所属的机器端进程仍在运行，跳过 (sessionId: ${sessionId}, pid: ${record.pid}, ownerPid: ${record.ownerPid})`
      );
      continue;
    }

    if (!probe.isProcessAlive(record.pid)) {
      dropFile();
      stats.removed += 1;
      continue;
    }

    // 从这里开始才有可能动手：两重校验必须同时满足
    const safeDir = resolvePathInsideRoots(record.userDataDir, [getUserDataRoot()]);
    if (!safeDir) {
      logger.warn(
        `浏览器 pid 登记里的用户数据目录不在数据根目录内，不清理该进程 (sessionId: ${sessionId}, pid: ${record.pid}): ${record.userDataDir}`
      );
      dropFile();
      stats.skipped += 1;
      continue;
    }

    // 本进程自己不可能是待清理的浏览器；pid <= 1 是系统进程，任何情况下都不动
    if (record.pid <= 1 || record.pid === process.pid) {
      logger.warn(`浏览器 pid 登记指向本进程或系统进程，不清理 (sessionId: ${sessionId}, pid: ${record.pid})`);
      dropFile();
      stats.skipped += 1;
      continue;
    }

    const commandLine = probe.readProcessCommandLine(record.pid);
    if (!commandLine.includes(`--user-data-dir=${record.userDataDir}`)) {
      logger.warn(
        `进程 ${record.pid} 的命令行不含记录的用户数据目录（pid 可能已被复用），不清理 (sessionId: ${sessionId}): ${commandLine.slice(0, 300)}`
      );
      dropFile();
      stats.skipped += 1;
      continue;
    }

    try {
      probe.killProcess(record.pid);
    } catch (error: unknown) {
      logger.warn(`清理遗留浏览器进程失败 (sessionId: ${sessionId}, pid: ${record.pid}):`, error);
      dropFile();
      stats.skipped += 1;
      continue;
    }
    logger.info(
      `已清理上次进程遗留的浏览器进程 (sessionId: ${sessionId}, pid: ${record.pid}, userDataDir: ${record.userDataDir})`
    );
    stats.killed += 1;

    const exited = await waitForExit(probe, record.pid, exitTimeoutMs);
    if (!exited) {
      logger.warn(
        `遗留浏览器进程收到 SIGKILL 后未在 ${exitTimeoutMs}ms 内退出 (sessionId: ${sessionId}, pid: ${record.pid})`
      );
    }
    dropFile();
  }

  return stats;
}
