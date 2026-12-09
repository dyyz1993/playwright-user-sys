/**
 * 机器端存储统计——受限并发与并发合并（B-09 修复，专属验收第 2 / 3 条）。
 *
 * 用包一层真实 fs/promises 的假 fs：stat 带可控延迟与在途计数，readdir 按路径计数。
 * - 受限并发（第 2 条）：峰值 > 1（确实并发了），且任何时刻都不超过上限；不断言耗时
 * - 合并并发（第 3 条）：同一时间的 N 次调用共享同一次扫描（根目录只被 readdir 一次）；
 *   扫描失败全员拿到同一个错误；失败后再调用能重新扫描成功；一次扫描结束后再调用会重新扫
 *   （证明没有缓存）
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const fakeFs = vi.hoisted(() => ({
  /** stat 的可控延迟（毫秒）：放大并发窗口用 */
  statDelayMs: 0,
  /** 此刻在途 stat 数 */
  statInFlight: 0,
  /** 在途 stat 峰值 */
  statPeak: 0,
  readdirCallsByPath: new Map<string, number>(),
}));

const mockUserDataRoot = vi.hoisted(() => ({ root: '' }));
/** 注入扫描失败用：置 true 时 getUserDataRoot 抛错（扫描没有任何容错口子，这是唯一入口） */
const rootFailure = vi.hoisted(() => ({ fail: false }));

vi.mock('fs/promises', async () => {
  const actual = await vi.importActual<typeof import('fs/promises')>('fs/promises');
  async function stat(...args: Parameters<typeof actual.stat>) {
    fakeFs.statInFlight += 1;
    fakeFs.statPeak = Math.max(fakeFs.statPeak, fakeFs.statInFlight);
    try {
      if (fakeFs.statDelayMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, fakeFs.statDelayMs));
      }
      return await actual.stat(...args);
    } finally {
      fakeFs.statInFlight -= 1;
    }
  }
  async function readdir(...args: Parameters<typeof actual.readdir>) {
    const target = String(args[0]);
    fakeFs.readdirCallsByPath.set(target, (fakeFs.readdirCallsByPath.get(target) ?? 0) + 1);
    return await actual.readdir(...args);
  }
  return {
    ...actual,
    stat,
    readdir,
    default: { ...actual, stat, readdir },
  };
});

vi.mock('../../../machine/config.js', () => ({
  CONFIG: { dataDir: '/data/playwright', tempDir: '/data/playwright/temp' },
  machineEnv: {},
  machineEnvSchema: {},
  parseMachineEnv: vi.fn(),
  default: { dataDir: '/data/playwright', tempDir: '/data/playwright/temp' },
}));

vi.mock('../../../machine/browser-utils.js', () => ({
  getUserDataRoot: () => {
    if (rootFailure.fail) {
      throw new Error('root boom');
    }
    return mockUserDataRoot.root;
  },
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { reportUserStorageUsage } from '../../../machine/services/storage-usage.service.js';

/** 并发上限：新代码导出 STORAGE_SCAN_MAX_CONCURRENT_STATS；旧代码没有这个导出，按任务定的 32 兜底 */
async function scanConcurrencyLimit(): Promise<number> {
  const mod = (await import('../../../machine/services/storage-usage.service.js')) as {
    STORAGE_SCAN_MAX_CONCURRENT_STATS?: number;
  };
  return typeof mod.STORAGE_SCAN_MAX_CONCURRENT_STATS === 'number' ? mod.STORAGE_SCAN_MAX_CONCURRENT_STATS : 32;
}

function writeFile(filePath: string, bytes: number): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, Buffer.alloc(bytes, 1));
}

let tmpRoot: string;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pus-storage-scan-'));
  mockUserDataRoot.root = tmpRoot;
  rootFailure.fail = false;
  fakeFs.statDelayMs = 0;
  fakeFs.statInFlight = 0;
  fakeFs.statPeak = 0;
  fakeFs.readdirCallsByPath.clear();
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe('受限并发（验收第 2 条）', () => {
  it('峰值大于 1（确实并发了），且任何时刻都不超过上限', async () => {
    // 40 个文件都在同一个用户的 sessions/ 下：旧实现对这个树只有一条串行链在 stat（峰值 1），
    // 新实现一次把整个目录的 stat 排进受限并发队列
    for (let i = 0; i < 40; i++) {
      writeFile(path.join(tmpRoot, '77', 'sessions', 's1', `f${i}.bin`), 10);
    }
    fakeFs.statDelayMs = 2;

    const report = await reportUserStorageUsage();

    expect(report.totalUserDataSize).toBe(400);
    const limit = await scanConcurrencyLimit();
    // 旧代码上红的就是这条：串行实现在途峰值只有 1
    expect(fakeFs.statPeak).toBeGreaterThan(1);
    expect(fakeFs.statPeak).toBeLessThanOrEqual(limit);
  });
});

describe('合并并发（验收第 3 条）', () => {
  beforeEach(() => {
    for (let i = 0; i < 20; i++) {
      writeFile(path.join(tmpRoot, '77', 'sessions', 's1', `f${i}.bin`), 10);
      writeFile(path.join(tmpRoot, '77', 'shared', `g${i}.bin`), 5);
    }
    fakeFs.statDelayMs = 2;
  });

  it('同时发起 N 次只扫描一遍（根目录只被 readdir 一次），N 个结果逐项相等', async () => {
    const reports = await Promise.all([
      reportUserStorageUsage(),
      reportUserStorageUsage(),
      reportUserStorageUsage(),
      reportUserStorageUsage(),
      reportUserStorageUsage(),
    ]);

    for (const report of reports) {
      expect(report).toEqual(reports[0]);
    }
    expect(reports[0].totalUserDataSize).toBe(20 * 15);
    expect(reports[0].users).toHaveLength(1);
    // 旧代码上红的就是这条：每次调用都全量扫一遍，根目录被 readdir 5 次
    expect(fakeFs.readdirCallsByPath.get(tmpRoot)).toBe(1);
  });

  it('扫描失败：N 个等待者拿到同一个错误；之后能重新扫描成功', async () => {
    rootFailure.fail = true;

    const settled = await Promise.allSettled([
      reportUserStorageUsage(),
      reportUserStorageUsage(),
      reportUserStorageUsage(),
      reportUserStorageUsage(),
      reportUserStorageUsage(),
    ]);

    const reasons = settled.map((result) => {
      expect(result.status).toBe('rejected');
      return result.status === 'rejected' ? result.reason : null;
    });
    for (const reason of reasons) {
      expect(String(reason)).toContain('root boom');
    }
    // 同一个错误（合并后所有等待者等的是同一个 promise）：旧代码是 5 次独立调用、5 个不同实例，红在这条
    expect(reasons[0]).toBe(reasons[1]);
    expect(reasons[0]).toBe(reasons[4]);

    rootFailure.fail = false;
    const report = await reportUserStorageUsage();
    expect(report.totalUserDataSize).toBe(20 * 15);
    expect(fakeFs.readdirCallsByPath.get(tmpRoot)).toBe(1);
  });

  it('上一次扫描成功结束后再调用会重新扫描（证明没有缓存）', async () => {
    await reportUserStorageUsage();
    const rootReaddirsAfterFirst = fakeFs.readdirCallsByPath.get(tmpRoot) ?? 0;

    writeFile(path.join(tmpRoot, '77', 'sessions', 's1', 'new.bin'), 100);
    const second = await reportUserStorageUsage();

    expect(fakeFs.readdirCallsByPath.get(tmpRoot)).toBe(rootReaddirsAfterFirst + 1);
    expect(second.totalUserDataSize).toBe(20 * 15 + 100);
  });
});
