import { describe, it, expect, vi, beforeEach, afterEach, afterAll } from 'vitest';
import fs from 'fs';
import os from 'os';
import path from 'path';

/**
 * 用户数据根目录（issue #106）
 *
 * USER_DATA_DIR 在模块加载时读一次（machine/config.ts），所以「未配置」和「已配置」各占一个测试文件：
 * 这里保证本文件加载时它没配，已配置的场景见 user-data-dir-configured.test.ts。
 */
const savedEnv = vi.hoisted(() => {
  const saved = process.env.USER_DATA_DIR;
  delete process.env.USER_DATA_DIR;
  return saved;
});

import { calculateUserDataDir, getUserDataRoot } from '../../../machine/browser-utils.js';
import { FileService, fileService, fileDirsFromDataDir } from '../../../machine/services/file.service.js';
import { CONFIG } from '../../../machine/config.js';

const SESSION_ID = '550e8400-e29b-41d4-a716-446655440000';

afterAll(() => {
  if (savedEnv === undefined) {
    delete process.env.USER_DATA_DIR;
  } else {
    process.env.USER_DATA_DIR = savedEnv;
  }
});

describe('getUserDataRoot - 未配置 USER_DATA_DIR', () => {
  it('返回值和改造前逐字节一致：<cwd>/data/user-data', () => {
    expect(getUserDataRoot()).toBe(path.join(process.cwd(), 'data', 'user-data'));
    expect(getUserDataRoot()).toBe(process.cwd() + path.sep + path.join('data', 'user-data'));
  });

  it('共享 / 独立 / 兼容三种 profile 都落在 <cwd>/data/user-data 下（精确字符串）', () => {
    const root = path.join(process.cwd(), 'data', 'user-data');
    expect(calculateUserDataDir(42, SESSION_ID, true)).toBe(path.join(root, '42', 'shared'));
    expect(calculateUserDataDir(42, SESSION_ID, false)).toBe(path.join(root, '42', 'sessions', SESSION_ID));
    expect(calculateUserDataDir(undefined, SESSION_ID, false)).toBe(path.join(root, 'sessions', SESSION_ID));
  });
});

describe('FileService - 目录跟随 dataDir', () => {
  let dataDir: string;

  beforeEach(() => {
    dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pus-file-dirs-'));
  });

  afterEach(() => {
    fs.rmSync(dataDir, { recursive: true, force: true });
  });

  it('不传任何选项：临时目录仍是相对的 data/temp（machine_file_path 的字符串不变）', () => {
    const service = new FileService();
    expect(service.validateFilePath(path.join('data', 'temp', 'sess-1', 'a.txt'))).toBe(true);
    expect(service.validateFilePath(path.join(os.tmpdir(), 'a.txt'))).toBe(false);
  });

  it('dataDir 在工作目录之外：temp / screenshots 用它的绝对路径', () => {
    expect(dataDir.startsWith(os.tmpdir())).toBe(true);
    const dirs = fileDirsFromDataDir(dataDir);
    expect(dirs.tempDir).toBe(path.join(dataDir, 'temp'));
    expect(dirs.screenshotDir).toBe(path.join(dataDir, 'screenshots'));
  });

  it('dataDir 就是默认的 <cwd>/data：tempDir 是 data/temp，和以前写死的字面量逐字节一致', () => {
    expect(fileDirsFromDataDir(path.join(process.cwd(), 'data')).tempDir).toBe('data/temp');
  });

  it('传入 dataDir 后：过期临时目录在 <dataDir>/temp 下被清理', async () => {
    const { tempDir } = fileDirsFromDataDir(dataDir);
    const service = new FileService({ tempDir });
    const stale = path.join(tempDir, 'stale-session');
    const fresh = path.join(tempDir, 'fresh-session');
    fs.mkdirSync(stale, { recursive: true });
    fs.mkdirSync(fresh, { recursive: true });
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    fs.utimesSync(stale, twoHoursAgo, twoHoursAgo);

    expect(await service.cleanupExpiredFiles(60 * 60 * 1000)).toBe(1);
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(fresh)).toBe(true);
  });

  it('传入 dataDir 后：过期截图在 <dataDir>/screenshots 下被清理，新截图保留', async () => {
    const { screenshotDir } = fileDirsFromDataDir(dataDir);
    const service = new FileService({ screenshotDir });
    fs.mkdirSync(screenshotDir, { recursive: true });
    const oldShot = path.join(screenshotDir, 'old.jpg');
    const newShot = path.join(screenshotDir, 'new.jpg');
    fs.writeFileSync(oldShot, 'old');
    fs.writeFileSync(newShot, 'new');
    const longAgo = new Date(Date.now() - 365 * 24 * 60 * 60 * 1000);
    fs.utimesSync(oldShot, longAgo, longAgo);

    expect(await service.cleanupOldScreenshots()).toBe(1);
    expect(fs.existsSync(oldShot)).toBe(false);
    expect(fs.existsSync(newShot)).toBe(true);
  });

  it('孤儿清理按传入的 userDataRoot 扫描：过期且不活跃的会话目录删除，活跃目录和 shared 保留', async () => {
    const userDataRoot = path.join(dataDir, 'user-data');
    const service = new FileService({ userDataRoot });
    const stale = path.join(userDataRoot, '7', 'sessions', 'stale-session');
    const active = path.join(userDataRoot, '7', 'sessions', 'active-session');
    const staleCompat = path.join(userDataRoot, 'sessions', 'stale-compat');
    const shared = path.join(userDataRoot, '7', 'shared');
    for (const dir of [stale, active, staleCompat, shared]) {
      fs.mkdirSync(dir, { recursive: true });
    }
    const twoDaysAgo = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    for (const dir of [stale, active, staleCompat, shared]) {
      fs.utimesSync(dir, twoDaysAgo, twoDaysAgo);
    }

    const cleaned = await service.cleanupOrphanUserData(new Set([active]), 1);
    expect(cleaned).toBe(2);
    expect(fs.existsSync(stale)).toBe(false);
    expect(fs.existsSync(staleCompat)).toBe(false);
    expect(fs.existsSync(active)).toBe(true);
    expect(fs.existsSync(shared)).toBe(true);
  });

  it('默认实例：落盘路径仍然可以通过注入校验', async () => {
    const { filePath } = await fileService.storeFile(SESSION_ID, 'a.txt', Buffer.from('abc'));
    try {
      expect(fileService.validateFilePath(filePath)).toBe(true);
      // DATA_DIR 是默认值（<cwd>/data）时，返回的 machine_file_path 还是以前那个相对路径字符串
      const expected = path.join(fileDirsFromDataDir(CONFIG.dataDir).tempDir, SESSION_ID, path.basename(filePath));
      expect(filePath).toBe(expected);
      if (CONFIG.dataDir === path.join(process.cwd(), 'data')) {
        expect(filePath.startsWith(`data${path.sep}temp${path.sep}`)).toBe(true);
      }
    } finally {
      await fileService.cleanupSessionFiles(SESSION_ID);
    }
  });
});
