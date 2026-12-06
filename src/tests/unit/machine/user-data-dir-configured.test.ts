import { describe, it, expect, vi, afterAll } from 'vitest';
import path from 'path';

/**
 * 配置了 USER_DATA_DIR（issue #106）。
 * 它在模块加载时读一次（machine/config.ts），所以必须在 import 之前设好；
 * 未配置的场景见 user-data-dir.test.ts。
 */
// vi.hoisted 里不能用 import 进来的 path（还没初始化），这里写字面量
const CONFIGURED_ROOT = '/srv/pus-user-data';
const savedEnv = vi.hoisted(() => {
  const saved = process.env.USER_DATA_DIR;
  process.env.USER_DATA_DIR = '/srv/pus-user-data';
  return saved;
});

import { calculateUserDataDir, getUserDataRoot } from '../../../machine/browser-utils.js';
import { machineEnv } from '../../../machine/config.js';

const SESSION_ID = '550e8400-e29b-41d4-a716-446655440000';

afterAll(() => {
  if (savedEnv === undefined) {
    delete process.env.USER_DATA_DIR;
  } else {
    process.env.USER_DATA_DIR = savedEnv;
  }
});

describe('getUserDataRoot - 配置了 USER_DATA_DIR', () => {
  it('machineEnv.USER_DATA_DIR 就是配置的值', () => {
    expect(machineEnv.USER_DATA_DIR).toBe(CONFIGURED_ROOT);
  });

  it('用户数据根目录落在配置的目录下', () => {
    expect(getUserDataRoot()).toBe(CONFIGURED_ROOT);
  });

  it('共享 / 独立 / 兼容三种 profile 都落在新根下（精确字符串）', () => {
    expect(calculateUserDataDir(42, SESSION_ID, true)).toBe(path.join(CONFIGURED_ROOT, '42', 'shared'));
    expect(calculateUserDataDir(42, SESSION_ID, false)).toBe(path.join(CONFIGURED_ROOT, '42', 'sessions', SESSION_ID));
    expect(calculateUserDataDir(undefined, SESSION_ID, false)).toBe(path.join(CONFIGURED_ROOT, 'sessions', SESSION_ID));
  });
});
