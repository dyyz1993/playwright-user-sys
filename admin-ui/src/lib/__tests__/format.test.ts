import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  formatBytes,
  formatDate,
  formatDateTime,
  formatDuration,
  formatJson,
  formatNumber,
  formatPercent,
  formatRelativeTime,
  maskApiKey,
  shortId,
} from '../format';

beforeAll(() => {
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-12-08T12:00:00'));
});

afterAll(() => {
  vi.useRealTimers();
});

describe('formatDateTime', () => {
  it('正常值：本地时区的 YYYY-MM-DD HH:mm:ss', () => {
    expect(formatDateTime('2026-12-07T11:20:41')).toBe('2026-12-07 11:20:41');
    expect(formatDateTime(new Date(2026, 11, 7, 11, 20, 41))).toBe('2026-12-07 11:20:41');
  });

  it('null / undefined / 空串 → 占位符', () => {
    expect(formatDateTime(null)).toBe('—');
    expect(formatDateTime(undefined)).toBe('—');
    expect(formatDateTime('')).toBe('—');
  });

  it('非法值 → 占位符', () => {
    expect(formatDateTime('not-a-date')).toBe('—');
    expect(formatDateTime(new Date('invalid'))).toBe('—');
  });
});

describe('formatDate', () => {
  it('正常值：YYYY-MM-DD', () => {
    expect(formatDate('2026-12-07T11:20:41')).toBe('2026-12-07');
  });

  it('null → 占位符', () => {
    expect(formatDate(null)).toBe('—');
  });

  it('非法值 → 占位符', () => {
    expect(formatDate('not-a-date')).toBe('—');
  });
});

describe('formatRelativeTime', () => {
  it('正常值：3 分钟前', () => {
    expect(formatRelativeTime('2026-12-08T11:57:00')).toBe('3 分钟前');
    expect(formatRelativeTime(new Date('2026-12-08T11:59:30'))).toBe('30 秒前');
  });

  it('null → 占位符', () => {
    expect(formatRelativeTime(null)).toBe('—');
  });

  it('非法值 → 占位符', () => {
    expect(formatRelativeTime('not-a-date')).toBe('—');
  });
});

describe('formatDuration', () => {
  it.each([
    [59, '59 秒'],
    [60, '1 分钟'],
    [3600, '1 小时'],
    [3660, '1 小时 1 分'],
  ])('%i 秒 → %s', (seconds, expected) => {
    expect(formatDuration(seconds)).toBe(expected);
  });

  it('分钟为 0 时省略分钟', () => {
    expect(formatDuration(7200)).toBe('2 小时');
  });

  it('小数秒向下取整', () => {
    expect(formatDuration(45.7)).toBe('45 秒');
    expect(formatDuration(0)).toBe('0 秒');
  });

  it('null / undefined / 非法值 → 占位符', () => {
    expect(formatDuration(null)).toBe('—');
    expect(formatDuration(undefined)).toBe('—');
    expect(formatDuration(Number.NaN)).toBe('—');
    expect(formatDuration(Number.POSITIVE_INFINITY)).toBe('—');
    expect(formatDuration(-5)).toBe('—');
  });
});

describe('formatBytes', () => {
  it('正常值：B / KB / MB / GB', () => {
    expect(formatBytes(842)).toBe('842 B');
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(12800)).toBe('12.5 KB');
    expect(formatBytes(1048576)).toBe('1.0 MB');
    expect(formatBytes(1.2 * 1024 ** 3)).toBe('1.2 GB');
  });

  it('超过 TB 后不再换算', () => {
    expect(formatBytes(2 * 1024 ** 5)).toBe('2048.0 TB');
  });

  it('null / undefined / 非法值 → 占位符', () => {
    expect(formatBytes(null)).toBe('—');
    expect(formatBytes(undefined)).toBe('—');
    expect(formatBytes(Number.NaN)).toBe('—');
    expect(formatBytes(-1)).toBe('—');
  });
});

describe('formatNumber', () => {
  it('正常值：千分位', () => {
    expect(formatNumber(12345)).toBe('12,345');
    expect(formatNumber(0)).toBe('0');
    expect(formatNumber(7)).toBe('7');
  });

  it('null → 占位符', () => {
    expect(formatNumber(null)).toBe('—');
  });

  it('非法值 → 占位符', () => {
    expect(formatNumber(Number.NaN)).toBe('—');
    expect(formatNumber(Number.POSITIVE_INFINITY)).toBe('—');
  });
});

describe('formatPercent', () => {
  it('正常值：四舍五入取整', () => {
    expect(formatPercent(33.4)).toBe('33%');
    expect(formatPercent(66.5)).toBe('67%');
    expect(formatPercent(0)).toBe('0%');
  });

  it('null → 占位符', () => {
    expect(formatPercent(null)).toBe('—');
  });

  it('非法值 → 占位符', () => {
    expect(formatPercent(Number.NaN)).toBe('—');
  });
});

describe('shortId', () => {
  it('长字符串截短为前 8 位 + 省略号', () => {
    expect(shortId('abcdefghij')).toBe('abcdefgh…');
  });

  it('不超过 8 位原样返回', () => {
    expect(shortId('abc')).toBe('abc');
  });

  it('head 可以自定义', () => {
    expect(shortId('abcdefghij', 4)).toBe('abcd…');
  });

  it('null / undefined / 空串 → 占位符', () => {
    expect(shortId(null)).toBe('—');
    expect(shortId(undefined)).toBe('—');
    expect(shortId('')).toBe('—');
  });
});

describe('maskApiKey', () => {
  it('长 Key：前 4 位 + •••• + 后 4 位', () => {
    expect(maskApiKey('sk-1234567890abcd')).toBe('sk-1••••abcd');
  });

  it('短 Key 全部打码', () => {
    expect(maskApiKey('abc')).toBe('••••');
  });

  it('null / undefined / 空串 → 占位符', () => {
    expect(maskApiKey(null)).toBe('—');
    expect(maskApiKey(undefined)).toBe('—');
    expect(maskApiKey('')).toBe('—');
  });
});

describe('formatJson', () => {
  it('正常值：缩进 2 格', () => {
    expect(formatJson({ a: 1 })).toBe('{\n  "a": 1\n}');
    expect(formatJson(null)).toBe('null');
  });

  it('undefined → 空字符串', () => {
    expect(formatJson(undefined)).toBe('');
  });

  it('循环引用 → 中文提示', () => {
    const circular: Record<string, unknown> = {};
    circular.self = circular;
    expect(formatJson(circular)).toBe('（无法展示的内容）');
  });
});
