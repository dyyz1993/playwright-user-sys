import { QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { Toaster } from 'sonner';
import { ThemeProvider } from '@/lib/ThemeProvider';
import { useTheme } from '@/lib/use-theme';
import { queryClient } from './query-client';

/** Toast 容器：直接用 sonner 包（不用 shadcn 的 ui/sonner，它依赖 next-themes），颜色跟随当前主题 */
function ToastWithTheme() {
  const { resolvedTheme } = useTheme();
  // style 不能省：Radix 的模态对话框打开期间会把 <body> 设成 pointer-events: none，
  // 不加的话叠在对话框上面的 Toast 连按钮都点不动（原因见 06 第 5.5 节）
  return (
    <Toaster position="top-right" theme={resolvedTheme} closeButton richColors style={{ pointerEvents: 'auto' }} />
  );
}

export function Providers({ children }: { children: ReactNode }) {
  return (
    <QueryClientProvider client={queryClient}>
      <ThemeProvider>
        {children}
        <ToastWithTheme />
      </ThemeProvider>
    </QueryClientProvider>
  );
}
