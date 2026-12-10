import { screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useCurrentUser, useLogout } from '@/api/queries';
import { TooltipProvider } from '@/components/ui/tooltip';
import { renderWithApp } from '@/test/render';
import { AppSidebar } from '../AppSidebar';

vi.mock('@/api/queries', () => ({
  useCurrentUser: vi.fn(),
  useLogout: vi.fn(),
}));

describe('AppSidebar', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(useCurrentUser).mockReturnValue({
      data: { id: 1, username: 'admin', role: 'admin' },
      isSuccess: true,
    } as never);
    vi.mocked(useLogout).mockReturnValue({
      mutate: vi.fn(),
      isPending: false,
    } as never);
  });

  it('preserves NavLink styles inside TooltipTrigger in collapsed tablet sidebar and shows brand icon', () => {
    const { container } = renderWithApp(
      <TooltipProvider>
        <AppSidebar mobileOpen={false} onMobileOpenChange={vi.fn()} />
      </TooltipProvider>,
      { route: '/dashboard' }
    );

    const tabletAside = container.querySelector('aside.md\\:block.xl\\:hidden');
    expect(tabletAside).not.toBeNull();
    if (!tabletAside) return;

    const links = Array.from(tabletAside.querySelectorAll('nav a'));
    expect(links.length).toBe(10);
    for (const link of links) {
      expect(link.className).not.toContain('function');
      expect(link.className).not.toContain('=>');
    }

    const dashboardLink = links.find((el) => el.getAttribute('href') === '/dashboard');
    const usersLink = links.find((el) => el.getAttribute('href') === '/users');
    expect(dashboardLink?.classList.contains('bg-sidebar-accent')).toBe(true);
    expect(dashboardLink?.classList.contains('text-info-text')).toBe(true);
    expect(usersLink?.classList.contains('bg-sidebar-accent')).toBe(false);
    expect(usersLink?.classList.contains('text-sidebar-foreground/80')).toBe(true);

    expect(screen.getByTestId('sidebar-collapsed-brand')).toBeInTheDocument();
  });

  it('keeps accessible user menu names consistent with visible text and uses high-contrast active nav color', () => {
    const { container } = renderWithApp(
      <TooltipProvider>
        <AppSidebar mobileOpen={false} onMobileOpenChange={vi.fn()} />
      </TooltipProvider>,
      { route: '/dashboard' }
    );

    const tabletAside = container.querySelector('aside.md\\:block.xl\\:hidden');
    const desktopAside = container.querySelector('aside.xl\\:block');
    expect(tabletAside).not.toBeNull();
    expect(desktopAside).not.toBeNull();
    if (!tabletAside || !desktopAside) return;

    const collapsedUserMenu = tabletAside.querySelector('[data-testid="sidebar-user-menu"]');
    expect(collapsedUserMenu).toHaveAttribute('aria-label', '账号菜单');

    const expandedUserMenu = desktopAside.querySelector('[data-testid="sidebar-user-menu"]');
    expect(expandedUserMenu).not.toHaveAttribute('aria-label');
    const srHint = expandedUserMenu?.querySelector('.sr-only');
    expect(srHint).toHaveTextContent('账号菜单');
    expect(expandedUserMenu?.textContent).toContain('admin');
    expect(expandedUserMenu?.textContent).toContain('管理员');

    const activeLink = desktopAside.querySelector('nav a[href="/dashboard"]');
    expect(activeLink?.classList.contains('text-info-text')).toBe(true);
    expect(activeLink?.classList.contains('text-sidebar-primary')).toBe(false);
  });
});
