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
    expect(links.length).toBe(9);
    for (const link of links) {
      expect(link.className).not.toContain('function');
      expect(link.className).not.toContain('=>');
    }

    const dashboardLink = links.find((el) => el.getAttribute('href') === '/dashboard');
    const usersLink = links.find((el) => el.getAttribute('href') === '/users');
    expect(dashboardLink?.classList.contains('bg-sidebar-accent')).toBe(true);
    expect(dashboardLink?.classList.contains('text-sidebar-primary')).toBe(true);
    expect(usersLink?.classList.contains('bg-sidebar-accent')).toBe(false);
    expect(usersLink?.classList.contains('text-sidebar-foreground/80')).toBe(true);

    expect(screen.getByTestId('sidebar-collapsed-brand')).toBeInTheDocument();
  });
});
