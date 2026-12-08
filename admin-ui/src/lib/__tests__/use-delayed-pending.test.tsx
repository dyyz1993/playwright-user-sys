import { act } from 'react';
import { renderHook } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { useDelayedPending } from '../use-delayed-pending';

afterEach(() => {
  vi.useRealTimers();
});

describe('useDelayedPending', () => {
  it('isPending 变 true 后 299ms 仍为 false，300ms 才为 true', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ pending }) => useDelayedPending(pending), {
      initialProps: { pending: false },
    });
    expect(result.current).toBe(false);
    rerender({ pending: true });
    act(() => {
      vi.advanceTimersByTime(299);
    });
    expect(result.current).toBe(false);
    act(() => {
      vi.advanceTimersByTime(1);
    });
    expect(result.current).toBe(true);
  });

  it('不到 300ms 就结束时从头到尾没有变成 true', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ pending }) => useDelayedPending(pending), {
      initialProps: { pending: false },
    });
    rerender({ pending: true });
    act(() => {
      vi.advanceTimersByTime(150);
    });
    rerender({ pending: false });
    act(() => {
      vi.advanceTimersByTime(1000);
    });
    expect(result.current).toBe(false);
  });

  it('isPending 回到 false 后立刻是 false', () => {
    vi.useFakeTimers();
    const { result, rerender } = renderHook(({ pending }) => useDelayedPending(pending), {
      initialProps: { pending: false },
    });
    rerender({ pending: true });
    act(() => {
      vi.advanceTimersByTime(300);
    });
    expect(result.current).toBe(true);
    rerender({ pending: false });
    expect(result.current).toBe(false);
  });
});
