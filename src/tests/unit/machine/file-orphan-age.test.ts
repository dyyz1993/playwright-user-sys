/**
 * 机器端：孤儿 user-data 目录保留时间（B-09 起环境变量可配，默认 6 小时，B-09 之前是常量 24）。
 * 真实文件系统样本；mockEnv 改值模拟「设了按设置值」。
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

const mockEnv = vi.hoisted(() => ({
  ORPHAN_USERDATA_MAX_AGE_HOURS: 6,
  SHARED_CLEANUP_AGE_DAYS: 30,
  SHARED_CLEANUP_ON_CLOSE: 'true',
}));

vi.mock('../../../machine/config.js', () => ({
  CONFIG: { dataDir: '/data/playwright', tempDir: '/data/playwright/temp' },
  machineEnv: mockEnv,
  default: { dataDir: '/data/playwright', tempDir: '/data/playwright/temp' },
}));

vi.mock('../../../machine/browser-utils.js', () => ({
  getUserDataRoot: () => '/data/playwright/user-data',
}));

vi.mock('@shared/utils/logger.js', () => ({
  logger: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
}));

import { FileService } from '../../../machine/services/file.service.js';

const HOUR = 60 * 60 * 1000;
let tmpRoot: string;

function makeOrphan(userId: string, sessionId: string, ageMs: number): string {
  const dir = path.join(tmpRoot, userId, 'sessions', sessionId);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'Cookies'), 'x');
  fs.utimesSync(dir, (Date.now() - ageMs) / 1000, (Date.now() - ageMs) / 1000);
  return dir;
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'pus-orphan-age-'));
  mockEnv.ORPHAN_USERDATA_MAX_AGE_HOURS = 6;
});

afterEach(() => {
  fs.rmSync(tmpRoot, { recursive: true, force: true });
  vi.restoreAllMocks();
});

describe('cleanupOrphanUserData 的保留时间（验收第 7 条）', () => {
  it('不传保留时间时读环境变量：默认 6 小时 —— 7 小时前的孤儿被删、5 小时前的保留', async () => {
    const service = new FileService({ userDataRoot: tmpRoot });
    const oldDir = makeOrphan('7', 'sess-old', 7 * HOUR);
    const freshDir = makeOrphan('7', 'sess-fresh', 5 * HOUR);

    const cleaned = await service.cleanupOrphanUserData(new Set());

    expect(cleaned).toBe(1);
    expect(fs.existsSync(oldDir)).toBe(false);
    expect(fs.existsSync(freshDir)).toBe(true);
  });

  it('B-09 之前是常量 24：7 小时前的孤儿按旧默认会保留，显式传 24 时确实保留', async () => {
    const service = new FileService({ userDataRoot: tmpRoot });
    const dir = makeOrphan('7', 'sess-old', 7 * HOUR);

    await service.cleanupOrphanUserData(new Set(), 24);

    expect(fs.existsSync(dir)).toBe(true);
  });

  it('设了按设置值：环境变量设 2 小时，3 小时前的孤儿被删', async () => {
    mockEnv.ORPHAN_USERDATA_MAX_AGE_HOURS = 2;
    const service = new FileService({ userDataRoot: tmpRoot });
    const dir = makeOrphan('7', 'sess-old', 3 * HOUR);

    const cleaned = await service.cleanupOrphanUserData(new Set());

    expect(cleaned).toBe(1);
    expect(fs.existsSync(dir)).toBe(false);
  });

  it('活跃会话的目录仍被跳过（缩短保留时间不会误删在跑的会话）', async () => {
    const service = new FileService({ userDataRoot: tmpRoot });
    const activeDir = makeOrphan('7', 'sess-active', 8 * HOUR);

    const cleaned = await service.cleanupOrphanUserData(new Set([activeDir]));

    expect(cleaned).toBe(0);
    expect(fs.existsSync(activeDir)).toBe(true);
  });
});
