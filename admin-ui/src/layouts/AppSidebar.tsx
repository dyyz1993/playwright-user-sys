import { ChevronsUpDown, LogOut, MonitorPlay, PanelLeftClose, PanelLeftOpen, UserRound } from 'lucide-react';
import { useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { NavLink, useMatch, useNavigate, useResolvedPath } from 'react-router-dom';
import { useCurrentUser, useLogout } from '@/api/queries';
import { NAV_ITEMS, type NavGroup, type NavItem } from '@/app/nav';
import { StatusBadge } from '@/components/shared/StatusBadge';
import { UserAvatar } from '@/components/shared/UserAvatar';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { roleView } from '@/lib/status-labels';
import { loadSetting, saveSetting } from '@/lib/storage';
import { cn } from '@/lib/utils';

const GROUPS: readonly NavGroup[] = ['概览', '运营', '记录', '系统'];

export type AppSidebarProps = {
  mobileOpen: boolean;
  onMobileOpenChange: (open: boolean) => void;
};

function SidebarNavItem({
  item,
  collapsed,
  onNavigate,
}: {
  item: NavItem;
  collapsed: boolean;
  onNavigate?: () => void;
}) {
  const Icon = item.icon;
  const resolved = useResolvedPath(item.to);
  const isActive = Boolean(useMatch({ path: resolved.pathname, end: false }));
  const link = (
    <NavLink
      to={item.to}
      onClick={onNavigate}
      className={cn(
        'relative flex items-center gap-3 rounded-md text-sm font-medium transition-colors',
        collapsed ? 'mx-auto h-10 w-10 justify-center p-0' : 'px-3 py-2',
        isActive
          ? 'bg-sidebar-accent text-info-text before:absolute before:inset-y-1 before:left-0 before:w-[3px] before:rounded-r before:bg-sidebar-primary'
          : 'text-sidebar-foreground/80 hover:bg-sidebar-accent hover:text-sidebar-accent-foreground'
      )}
    >
      <Icon aria-hidden className="h-5 w-5 shrink-0" />
      {collapsed ? <span className="sr-only">{item.label}</span> : <span className="truncate">{item.label}</span>}
    </NavLink>
  );

  if (!collapsed) return link;
  return (
    <Tooltip>
      <TooltipTrigger asChild>{link}</TooltipTrigger>
      <TooltipContent side="right">{item.group ? `${item.group} · ${item.label}` : item.label}</TooltipContent>
    </Tooltip>
  );
}

function SidebarContent({
  collapsed,
  onToggleCollapse,
  onNavigate,
}: {
  collapsed: boolean;
  onToggleCollapse?: () => void;
  onNavigate?: () => void;
}) {
  const { data: user } = useCurrentUser();
  const navigate = useNavigate();
  const logout = useLogout();
  const queryClient = useQueryClient();

  const isAdmin = user?.role === 'admin';
  const visibleItems = NAV_ITEMS.filter((item) => !item.adminOnly || isAdmin);
  const groupedItems = GROUPS.map((group) => ({
    group,
    items: visibleItems.filter((item) => item.group === group),
  })).filter((entry) => entry.items.length > 0);
  const bottomItems = visibleItems.filter((item) => item.group === null);
  const roleBadge = roleView(user?.role);

  const handleLogout = () => {
    onNavigate?.();
    // 把全部查询标记失效但「不自动重拉」（refetchType:'none'）：
    // - 挂载中的观察者（包括还挂在受保护路由上的 RequireAuth）继续看到已有数据，不会
    //   因重拉拿到 401 → null 而抢先重定向到 /login?returnTo=…（AC-auth-21；实测卸载
    //   cleanup 里 clear() 也会在提交窗口内触发同样的竞态）
    // - 登录页挂载时数据已 stale，会重新拉取拿到未登录，不会显示上一个账号
    // - 再次登录后 login mutation 会再 invalidate(['auth'])，各页挂载即重拉，无陈旧数据
    // 只失效 current-user：登录页挂载时会重新拉取（拿到未登录），不会复用上一个账号。
    // refetchType:'none' 保证失效本身不触发重拉，守卫全程看到已有数据。其它查询的残留
    // 缓存在会话真正失效后由 query-client.ts 的 401 onError 兜底清理并跳转
    void queryClient.invalidateQueries({ queryKey: ['auth'], refetchType: 'none' });
    void navigate('/login', { replace: true });
    logout.mutate();
  };

  return (
    <div className="flex h-full flex-col bg-sidebar text-sidebar-foreground">
      <div
        className={cn(
          'flex h-14 shrink-0 items-center border-b border-sidebar-border',
          collapsed ? 'justify-center px-2' : 'justify-between px-4'
        )}
      >
        {!collapsed ? (
          <div className="flex min-w-0 items-center gap-2 font-semibold">
            <MonitorPlay aria-hidden className="h-5 w-5 shrink-0 text-sidebar-primary" />
            <span className="truncate">管理后台</span>
          </div>
        ) : !onToggleCollapse ? (
          <MonitorPlay
            aria-hidden
            data-testid="sidebar-collapsed-brand"
            className="h-5 w-5 shrink-0 text-sidebar-primary"
          />
        ) : null}
        {onToggleCollapse ? (
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-8 w-8 shrink-0"
            aria-label={collapsed ? '展开侧栏' : '折叠侧栏'}
            onClick={onToggleCollapse}
          >
            {collapsed ? (
              <PanelLeftOpen aria-hidden className="h-4 w-4" />
            ) : (
              <PanelLeftClose aria-hidden className="h-4 w-4" />
            )}
          </Button>
        ) : null}
      </div>

      <nav aria-label="主导航" className="flex-1 space-y-4 overflow-y-auto px-2 py-3">
        {groupedItems.map(({ group, items }) => (
          <div key={group} className="space-y-1">
            {!collapsed ? <p className="px-3 text-xs font-medium text-muted-foreground">{group}</p> : null}
            <div className="space-y-0.5">
              {items.map((item) => (
                <SidebarNavItem key={item.to} item={item} collapsed={collapsed} onNavigate={onNavigate} />
              ))}
            </div>
          </div>
        ))}
      </nav>

      <div className="shrink-0 space-y-2 border-t border-sidebar-border p-2">
        {bottomItems.map((item) => (
          <SidebarNavItem key={item.to} item={item} collapsed={collapsed} onNavigate={onNavigate} />
        ))}

        <DropdownMenu>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              aria-label={collapsed ? '账号菜单' : undefined}
              data-testid="sidebar-user-menu"
              className={cn(
                'flex w-full items-center gap-2.5 rounded-md p-2 text-left transition-colors hover:bg-sidebar-accent',
                collapsed && 'justify-center p-1.5'
              )}
            >
              <UserAvatar username={user?.username} size="sm" />
              {!collapsed ? (
                <>
                  <span className="sr-only">账号菜单</span>
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-sidebar-foreground">{user?.username ?? '—'}</p>
                    <div className="mt-0.5">
                      <StatusBadge tone={roleBadge.tone}>{roleBadge.label}</StatusBadge>
                    </div>
                  </div>
                  <ChevronsUpDown aria-hidden className="h-4 w-4 shrink-0 text-muted-foreground" />
                </>
              ) : null}
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent side={collapsed ? 'right' : 'top'} align="start" className="w-48">
            <DropdownMenuItem
              onClick={() => {
                onNavigate?.();
                void navigate('/profile');
              }}
            >
              <UserRound aria-hidden className="h-4 w-4" />
              个人资料
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              data-testid="user-menu-logout"
              onClick={handleLogout}
              className="text-destructive-text focus:text-destructive-text"
            >
              <LogOut aria-hidden className="h-4 w-4" />
              登出
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
    </div>
  );
}

export function AppSidebar({ mobileOpen, onMobileOpenChange }: AppSidebarProps) {
  const [desktopCollapsed, setDesktopCollapsed] = useState(() => loadSetting('sidebarCollapsed') === 'true');

  const handleToggle = () => {
    setDesktopCollapsed((prev) => {
      const next = !prev;
      saveSetting('sidebarCollapsed', String(next));
      return next;
    });
  };

  return (
    <>
      <aside
        data-full-bleed="true"
        className={cn('hidden shrink-0 border-r border-sidebar-border md:block xl:hidden', 'w-14')}
      >
        <SidebarContent collapsed />
      </aside>
      <aside
        data-full-bleed="true"
        className={cn(
          'hidden shrink-0 border-r border-sidebar-border transition-[width] duration-200 xl:block',
          desktopCollapsed ? 'w-14' : 'w-60'
        )}
      >
        <SidebarContent collapsed={desktopCollapsed} onToggleCollapse={handleToggle} />
      </aside>

      <Sheet open={mobileOpen} onOpenChange={onMobileOpenChange}>
        <SheetContent side="left" className="w-64 p-0 md:hidden">
          <SheetHeader className="sr-only">
            <SheetTitle>导航菜单</SheetTitle>
          </SheetHeader>
          <SidebarContent collapsed={false} onNavigate={() => onMobileOpenChange(false)} />
        </SheetContent>
      </Sheet>
    </>
  );
}
