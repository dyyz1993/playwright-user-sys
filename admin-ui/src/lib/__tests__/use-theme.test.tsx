import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ThemeProvider } from '../ThemeProvider';
import { useTheme } from '../use-theme';

type MediaListener = (event: { matches: boolean }) => void;

let mediaListeners: MediaListener[] = [];
let systemDark = false;

function installMatchMediaStub(): void {
  const stub = vi.fn(() => ({
    matches: systemDark,
    addEventListener: (_type: string, listener: MediaListener) => {
      mediaListeners.push(listener);
    },
    removeEventListener: (_type: string, listener: MediaListener) => {
      mediaListeners = mediaListeners.filter((item) => item !== listener);
    },
  }));
  Object.defineProperty(window, 'matchMedia', { writable: true, value: stub });
}

function Probe() {
  const { preference, resolvedTheme, setPreference } = useTheme();
  return (
    <div>
      <span data-testid="value">
        {preference}:{resolvedTheme}
      </span>
      <button type="button" data-testid="to-dark" onClick={() => setPreference('dark')}>
        深色
      </button>
      <button type="button" data-testid="to-light" onClick={() => setPreference('light')}>
        浅色
      </button>
    </div>
  );
}

beforeEach(() => {
  systemDark = false;
  mediaListeners = [];
  installMatchMediaStub();
  localStorage.clear();
  document.documentElement.classList.remove('dark');
});

afterEach(() => {
  document.documentElement.classList.remove('dark');
});

describe('ThemeProvider / useTheme', () => {
  it('默认跟随系统', () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    );
    expect(screen.getByTestId('value')).toHaveTextContent('system:light');
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('跟随系统时，系统切换到深色会跟着变', () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    );
    systemDark = true;
    act(() => {
      mediaListeners.forEach((listener) => listener({ matches: true }));
    });
    expect(screen.getByTestId('value')).toHaveTextContent('system:dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });

  it('切换偏好后 <html> 的 dark 类跟着变，偏好写进 localStorage', () => {
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    );
    fireEvent.click(screen.getByTestId('to-dark'));
    expect(screen.getByTestId('value')).toHaveTextContent('dark:dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
    expect(localStorage.getItem('pus-admin.theme')).toBe('dark');

    fireEvent.click(screen.getByTestId('to-light'));
    expect(document.documentElement.classList.contains('dark')).toBe(false);
  });

  it('存过的偏好刷新后还在', () => {
    localStorage.setItem('pus-admin.theme', 'dark');
    render(
      <ThemeProvider>
        <Probe />
      </ThemeProvider>
    );
    expect(screen.getByTestId('value')).toHaveTextContent('dark:dark');
    expect(document.documentElement.classList.contains('dark')).toBe(true);
  });
});
