import { useEffect, useState } from 'react';

/** 加载态持续超过 delayMs 才算「在加载」：快速返回的请求不会让骨架一闪而过 */
export function useDelayedPending(isPending: boolean, delayMs = 300): boolean {
  const [shown, setShown] = useState(false);
  useEffect(() => {
    if (!isPending) {
      setShown(false);
      return;
    }
    const timer = setTimeout(() => setShown(true), delayMs);
    return () => clearTimeout(timer);
  }, [isPending, delayMs]);
  return isPending && shown;
}
