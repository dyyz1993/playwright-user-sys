import { afterEach, describe, expect, it, vi } from 'vitest';
import { generateRandomPassword } from '../password';

function classCounts(password: string): { lower: number; upper: number; digit: number } {
  return {
    lower: (password.match(/[a-z]/g) ?? []).length,
    upper: (password.match(/[A-Z]/g) ?? []).length,
    digit: (password.match(/[0-9]/g) ?? []).length,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('generateRandomPassword', () => {
  it('默认长度 16，三类字符各至少一个', () => {
    const password = generateRandomPassword();
    expect(password).toHaveLength(16);
    const counts = classCounts(password);
    expect(counts.lower).toBeGreaterThanOrEqual(1);
    expect(counts.upper).toBeGreaterThanOrEqual(1);
    expect(counts.digit).toBeGreaterThanOrEqual(1);
  });

  it('自定义长度 8 仍然三类齐全', () => {
    const password = generateRandomPassword(8);
    expect(password).toHaveLength(8);
    const counts = classCounts(password);
    expect(counts.lower).toBeGreaterThanOrEqual(1);
    expect(counts.upper).toBeGreaterThanOrEqual(1);
    expect(counts.digit).toBeGreaterThanOrEqual(1);
  });

  it('连续两次不相同（真实随机源）', () => {
    expect(generateRandomPassword()).not.toBe(generateRandomPassword());
  });

  it('固定随机源下仍然三类齐全且两次不同', () => {
    let state = 42;
    vi.stubGlobal('crypto', {
      getRandomValues: (buffer: Uint32Array) => {
        state = (state * 1103515245 + 12345) % 2147483648;
        buffer[0] = state;
        return buffer;
      },
    });
    const first = generateRandomPassword();
    const second = generateRandomPassword();
    expect(first).toHaveLength(16);
    expect(second).toHaveLength(16);
    expect(first).not.toBe(second);
    for (const password of [first, second]) {
      const counts = classCounts(password);
      expect(counts.lower).toBeGreaterThanOrEqual(1);
      expect(counts.upper).toBeGreaterThanOrEqual(1);
      expect(counts.digit).toBeGreaterThanOrEqual(1);
    }
  });
});
