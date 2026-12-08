import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ThemeContext } from '@/lib/use-theme';
import { AppTopbar } from '../AppTopbar';

describe('AppTopbar accessibility', () => {
  it('command trigger aria-label includes visible text and kbd hint is aria-hidden with neutral contrast', () => {
    render(
      <ThemeContext.Provider value={{ preference: 'light', resolvedTheme: 'light', setPreference: vi.fn() }}>
        <AppTopbar title="仪表盘" onOpenMobileMenu={vi.fn()} onOpenCommandPalette={vi.fn()} />
      </ThemeContext.Provider>
    );

    const trigger = screen.getByTestId('topbar-command-trigger');
    expect(trigger).toHaveAttribute('aria-label', '搜索，打开命令面板');
    expect(trigger.textContent).toContain('搜索');

    const kbd = trigger.querySelector('kbd');
    expect(kbd).not.toBeNull();
    expect(kbd).toHaveAttribute('aria-hidden', 'true');
    expect(kbd?.className).toContain('text-neutral-text');
    expect(kbd?.className).not.toContain('text-muted-foreground');
  });
});
