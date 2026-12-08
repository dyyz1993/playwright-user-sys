import { act } from 'react';
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useNow } from '../use-now';

afterEach(() => {
  vi.useRealTimers();
});

describe('useNow', () => {
  it('按 interval 刷新当前时间', () => {
    vi.useFakeTimers();
    vi.setSystemTime(1_000_000);
    const { result } = renderHook(() => useNow(1000));
    const first = result.current;
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current).not.toBe(first);
    expect(result.current).toBe(Date.now());
  });

  it('页面隐藏时暂停刷新', () => {
    vi.useFakeTimers();
    const { result } = renderHook(() => useNow(1000));
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    const before = result.current;
    act(() => {
      vi.advanceTimersByTime(5000);
    });
    expect(result.current).toBe(before);
    Object.defineProperty(document, 'hidden', { value: false, configurable: true });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current).toBe(Date.now());
  });
});
