import { MonitorPlay } from 'lucide-react';
import { Outlet } from 'react-router-dom';
import { TooltipProvider } from '@/components/ui/tooltip';

export function AuthLayout() {
  return (
    <TooltipProvider>
      <div className="relative flex min-h-dvh w-full flex-col items-center justify-center bg-muted p-4 sm:p-6">
        <div className="absolute left-4 top-4 flex items-center gap-2 text-sm font-semibold text-foreground sm:left-6 sm:top-6">
          <MonitorPlay aria-hidden className="h-5 w-5 text-primary" />
          <span>管理后台</span>
        </div>
        <div className="flex w-full max-w-[400px] flex-col items-center">
          <Outlet />
        </div>
      </div>
    </TooltipProvider>
  );
}
