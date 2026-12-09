import { Laptop, Menu, Moon, Search, Sun } from 'lucide-react';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useTheme, type ThemePreference } from '@/lib/use-theme';

export type AppTopbarProps = {
  title: string;
  onOpenMobileMenu: () => void;
  onOpenCommandPalette: () => void;
};

const THEME_OPTIONS: { value: ThemePreference; label: string; icon: typeof Sun }[] = [
  { value: 'light', label: '浅色', icon: Sun },
  { value: 'dark', label: '深色', icon: Moon },
  { value: 'system', label: '跟随系统', icon: Laptop },
];

export function AppTopbar({ title, onOpenMobileMenu, onOpenCommandPalette }: AppTopbarProps) {
  const { preference, resolvedTheme, setPreference } = useTheme();

  return (
    <header className="flex h-14 shrink-0 items-center justify-between border-b bg-background px-4 md:px-6">
      <div className="flex min-w-0 items-center gap-2">
        <Button
          type="button"
          variant="ghost"
          size="icon"
          className="h-9 w-9 md:hidden"
          aria-label="打开导航菜单"
          onClick={onOpenMobileMenu}
        >
          <Menu aria-hidden className="h-5 w-5" />
        </Button>
        <span className="truncate text-base font-semibold text-foreground">{title}</span>
      </div>

      <div className="flex shrink-0 items-center gap-2">
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={onOpenCommandPalette}
          aria-label="搜索 ⌘K，打开命令面板"
          data-testid="topbar-command-trigger"
          className="h-8 gap-2 px-2.5 text-muted-foreground"
        >
          <Search aria-hidden className="h-4 w-4" />
          <span className="hidden sm:inline">搜索</span>
          <kbd
            aria-hidden="true"
            className="hidden rounded border bg-muted px-1.5 py-0.5 font-mono text-[11px] text-neutral-text sm:inline"
          >
            ⌘K
          </kbd>
        </Button>

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              className="h-8 w-8"
              aria-label="切换主题"
              data-testid="topbar-theme-trigger"
            >
              {resolvedTheme === 'dark' ? (
                <Moon aria-hidden className="h-4 w-4" />
              ) : (
                <Sun aria-hidden className="h-4 w-4" />
              )}
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end">
            {THEME_OPTIONS.map((opt) => {
              const Icon = opt.icon;
              return (
                <DropdownMenuItem
                  key={opt.value}
                  data-testid={`theme-option-${opt.value}`}
                  onClick={() => setPreference(opt.value)}
                  className={preference === opt.value ? 'bg-accent font-medium' : undefined}
                >
                  <Icon aria-hidden className="h-4 w-4" />
                  {opt.label}
                </DropdownMenuItem>
              );
            })}
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </header>
  );
}
