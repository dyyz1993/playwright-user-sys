import { useEffect, useState } from 'react';
import { Outlet, useMatches, useNavigation } from 'react-router-dom';
import { useCurrentUser } from '@/api/queries';
import { PageSkeleton } from '@/components/shared/PageSkeleton';
import { RouteProgress } from '@/components/shared/RouteProgress';
import { TooltipProvider } from '@/components/ui/tooltip';
import { AppSidebar } from './AppSidebar';
import { AppTopbar } from './AppTopbar';
import { CommandPalette } from './CommandPalette';

type TitleHandle = { title?: string };

export function AppShell() {
  const { isSuccess } = useCurrentUser();
  const matches = useMatches();
  const navigation = useNavigation();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [paletteOpen, setPaletteOpen] = useState(false);

  const title = [...matches].reverse().find((m) => (m.handle as TitleHandle | undefined)?.title)?.handle as
    | TitleHandle
    | undefined;

  useEffect(() => {
    document.title = title?.title ? `${title.title} · 管理后台` : '管理后台';
  }, [title]);

  if (!isSuccess) return <PageSkeleton />;

  return (
    <TooltipProvider>
      <div className="flex h-dvh overflow-hidden bg-background">
        <AppSidebar mobileOpen={mobileOpen} onMobileOpenChange={setMobileOpen} />
        <div className="flex min-w-0 flex-1 flex-col">
          <AppTopbar
            title={title?.title ?? ''}
            onOpenMobileMenu={() => setMobileOpen(true)}
            onOpenCommandPalette={() => setPaletteOpen(true)}
          />
          <main className="flex-1 overflow-y-auto p-4 md:p-6">
            <Outlet />
          </main>
        </div>
        <CommandPalette open={paletteOpen} onOpenChange={setPaletteOpen} />
        <RouteProgress navigating={navigation.state !== 'idle'} />
      </div>
    </TooltipProvider>
  );
}
