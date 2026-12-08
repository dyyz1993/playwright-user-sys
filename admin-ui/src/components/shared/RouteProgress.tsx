import { useEffect, useState } from 'react';
import { useDelayedPending } from '@/lib/use-delayed-pending';

export type RouteProgressProps = {
  navigating: boolean;
  testId?: string;
};

/** 路由切换超过 200ms 时在顶部显示细进度条；切页完成后约 420ms 收起 */
export function RouteProgress({ navigating, testId }: RouteProgressProps) {
  const show = useDelayedPending(navigating, 200);
  const [visible, setVisible] = useState(false);

  useEffect(() => {
    if (show) {
      setVisible(true);
      return;
    }
    if (!visible) return;
    const timer = window.setTimeout(() => setVisible(false), 420);
    return () => window.clearTimeout(timer);
  }, [show, visible]);

  if (!visible) return null;

  return (
    <div
      data-testid={testId}
      role="progressbar"
      aria-label="页面切换中"
      className="pointer-events-none fixed inset-x-0 top-0 z-50 h-0.5 overflow-hidden bg-primary/20"
    >
      <div className="h-full w-1/3 animate-refetch bg-primary" />
    </div>
  );
}
