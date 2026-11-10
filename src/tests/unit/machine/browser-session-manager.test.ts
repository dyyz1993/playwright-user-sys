import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BrowserService } from '@machine/browser.service.js';

describe('BrowserService Session Manager API', () => {
  let service: BrowserService;
  const createdSessionIds: string[] = [];

  beforeEach(() => {
    service = BrowserService.getInstance();
    service.stopActivityReporting();
  });

  afterEach(() => {
    for (const id of createdSessionIds) {
      service.deleteSession(id);
    }
    createdSessionIds.length = 0;
  });

  function trackSetSession(id: string, ctx: Parameters<BrowserService['setSession']>[1]) {
    createdSessionIds.push(id);
    service.setSession(id, ctx);
  }

  describe('getSession', () => {
    it('should return undefined for non-existent session', () => {
      expect(service.getSession('non-existent')).toBeUndefined();
    });

    it('should return session info after setSession', async () => {
      const ctx = {
        port: 9222,
        browser: {} as unknown as Record<string, unknown>,
        path: '/devtools/browser/abc',
        lastActivity: Date.now(),
        startTime: Date.now(),
        wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/abc',
        config: {},
      };
      trackSetSession('test-id', ctx);
      expect(service.getSession('test-id')).toEqual(ctx);
    });
  });

  describe('hasSession', () => {
    it('should return false for non-existent session', () => {
      expect(service.hasSession('non-existent')).toBe(false);
    });

    it('should return true after setSession', () => {
      trackSetSession('test-id', {
        port: 9222,
        browser: {} as unknown as Record<string, unknown>,
        path: '/devtools/browser/abc',
        lastActivity: Date.now(),
        startTime: Date.now(),
        wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/abc',
        config: {},
      });
      expect(service.hasSession('test-id')).toBe(true);
    });
  });

  describe('setSession / getSession / deleteSession', () => {
    it('should set, get, and delete a session', () => {
      const ctx = {
        port: 9222,
        browser: {} as unknown as Record<string, unknown>,
        path: '/devtools/browser/abc',
        lastActivity: 1000,
        startTime: 1000,
        wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/abc',
        config: { fps: 15 },
      };

      trackSetSession('s1', ctx);
      expect(service.getSession('s1')).toEqual(ctx);
      expect(service.hasSession('s1')).toBe(true);

      const deleted = service.deleteSession('s1');
      expect(deleted).toBe(true);
      expect(service.getSession('s1')).toBeUndefined();
      expect(service.hasSession('s1')).toBe(false);
    });

    it('deleteSession returns false for non-existent session', () => {
      expect(service.deleteSession('ghost')).toBe(false);
    });
  });

  describe('updateSessionConfig remote-control contract', () => {
    function trackConfigSession(id: string) {
      trackSetSession(id, {
        port: 9222,
        browser: {} as unknown as Record<string, unknown>,
        path: '/devtools/browser/abc',
        lastActivity: Date.now(),
        startTime: Date.now(),
        wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/abc',
        config: {
          fps: 15,
          interactionMode: 'general_navigation',
          touchMode: 'touchpad',
          remoteCursor: false,
          remoteCursorPreview: false,
          remoteCursorCalibrated: false,
        },
      });
    }

    it('sets and clears the stream clip', () => {
      trackConfigSession('config-clip');
      expect(service.updateSessionConfig('config-clip', { clip: { x: 10, y: 20, width: 300, height: 200 } })).toBe(
        true
      );
      expect(service.getSessionConfig('config-clip')?.clip).toEqual({ x: 10, y: 20, width: 300, height: 200 });

      expect(service.updateSessionConfig('config-clip', { clip: null })).toBe(true);
      expect(service.getSessionConfig('config-clip')?.clip).toBeUndefined();
    });

    it('rejects enabling the remote cursor before calibration', () => {
      trackConfigSession('config-cursor');
      expect(service.updateSessionConfig('config-cursor', { remoteCursor: true })).toBe(false);
      expect(service.getSessionConfig('config-cursor')?.remoteCursor).toBe(false);

      expect(service.updateSessionConfig('config-cursor', { remoteCursorPreview: true })).toBe(true);
      expect(service.getSessionConfig('config-cursor')?.remoteCursorPreview).toBe(true);
      expect(
        service.updateSessionConfig('config-cursor', {
          remoteCursor: true,
          remoteCursorPreview: false,
          remoteCursorCalibrated: true,
        })
      ).toBe(false);
      expect(service.getSessionConfig('config-cursor')?.remoteCursor).toBe(false);
      expect(service.getSessionConfig('config-cursor')?.remoteCursorCalibrated).toBe(false);
    });

    it('enables the remote cursor only after server-verified challenge points', async () => {
      trackConfigSession('config-cursor-challenge');
      let cursorPosition = { x: 0, y: 0 };
      const calibrationPage = {
        viewport: () => ({ width: 400, height: 300 }),
        evaluate: vi.fn(async (_callback: unknown, nonce: string) => ({
          nonce,
          visible: true,
          x: cursorPosition.x,
          y: cursorPosition.y,
        })),
      };

      const first = await service.startRemoteCursorCalibration('config-cursor-challenge', calibrationPage as never);
      expect(first).toBeTruthy();
      expect(first?.total).toBe(3);
      expect(service.getSessionConfig('config-cursor-challenge')?.remoteCursorPreview).toBe(true);
      expect(service.getSessionConfig('config-cursor-challenge')?.remoteCursorCalibrated).toBe(false);

      expect(
        await service.updateSessionConfig('config-cursor-challenge', {
          remoteCursor: true,
          remoteCursorPreview: false,
          remoteCursorCalibrated: true,
        })
      ).toBe(false);

      cursorPosition = { x: (first?.x ?? 0) + 50, y: first?.y ?? 0 };
      const miss = await service.verifyRemoteCursorCalibration('config-cursor-challenge', calibrationPage as never);
      expect(miss.status).toBe('pending');

      let challenge = first!;
      const results: unknown[] = [];
      for (let index = 0; index < challenge.total; index += 1) {
        cursorPosition = { x: challenge.x, y: challenge.y };
        const result = await service.verifyRemoteCursorCalibration('config-cursor-challenge', calibrationPage as never);
        results.push(result);
        if (index < challenge.total - 1) {
          expect(result.status).toBe('next');
          if (result.status !== 'next') throw new Error('unreachable');
          challenge = result.challenge;
        } else {
          expect(result.status).toBe('completed');
        }
      }

      const config = service.getSessionConfig('config-cursor-challenge');
      expect(config?.remoteCursor).toBe(true);
      expect(config?.remoteCursorPreview).toBe(false);
      expect(config?.remoteCursorCalibrated).toBe(true);
    });
  });

  describe('browser tab tracking', () => {
    function createPage(id: string, url: string, title = url) {
      return {
        isClosed: () => false,
        target: () => ({ _targetId: id, url: () => url }),
        url: () => url,
        title: async () => title,
      };
    }

    function trackTabSession(id: string, pages: Array<ReturnType<typeof createPage>>) {
      trackSetSession(id, {
        port: 9222,
        browser: {
          isConnected: () => true,
          pages: async () => pages as never[],
          on: () => undefined,
        } as unknown as Record<string, unknown>,
        path: '/devtools/browser/abc',
        lastActivity: Date.now(),
        startTime: Date.now(),
        wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/abc',
        config: {},
        activePageId: 'page-1',
      });
    }

    it('lists tabs with stable target ids and identifies the active tab', async () => {
      const first = createPage('page-1', 'https://example.com/one', 'One');
      const second = createPage('page-2', 'https://example.com/two', 'Two');
      trackTabSession('tab-tracking', [first, second]);

      const tabs = await service.listBrowserTabs('tab-tracking');
      expect(tabs).toEqual([
        { id: 'page-1', url: 'https://example.com/one', title: 'One', active: true },
        { id: 'page-2', url: 'https://example.com/two', title: 'Two', active: false },
      ]);

      await expect(service.setActivePage('tab-tracking', second as never)).resolves.toBe(true);
      expect((await service.listBrowserTabs('tab-tracking')).find((tab) => tab.id === 'page-2')?.active).toBe(true);
      await expect(service.getSessionPage('tab-tracking')).resolves.toBe(second);
    });
  });

  describe('sessionCount', () => {
    it('should reflect added and removed sessions', () => {
      const ctx = {
        port: 9222,
        browser: {} as unknown as Record<string, unknown>,
        path: '/devtools/browser/abc',
        lastActivity: Date.now(),
        startTime: Date.now(),
        wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/abc',
        config: {},
      };

      const countBefore = service.sessionCount();
      trackSetSession('a', ctx);
      trackSetSession('b', ctx);
      expect(service.sessionCount()).toBe(countBefore + 2);

      service.deleteSession('a');
      expect(service.sessionCount()).toBe(countBefore + 1);
    });
  });

  describe('sessionKeys', () => {
    it('should return all session IDs after adding', () => {
      const ctx = {
        port: 9222,
        browser: {} as unknown as Record<string, unknown>,
        path: '/devtools/browser/abc',
        lastActivity: Date.now(),
        startTime: Date.now(),
        wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/abc',
        config: {},
      };

      trackSetSession('x', ctx);
      trackSetSession('y', ctx);
      const keys = service.sessionKeys();
      expect(keys).toContain('x');
      expect(keys).toContain('y');
    });
  });

  describe('sessionValues', () => {
    it('should return all session contexts', () => {
      const ctx1 = {
        port: 9222,
        browser: {} as unknown as Record<string, unknown>,
        path: '/devtools/browser/abc',
        lastActivity: Date.now(),
        startTime: Date.now(),
        wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/abc',
        config: { fps: 15 },
      };
      const ctx2 = {
        port: 9223,
        browser: {} as unknown as Record<string, unknown>,
        path: '/devtools/browser/def',
        lastActivity: Date.now(),
        startTime: Date.now(),
        wsEndpoint: 'ws://127.0.0.1:9223/devtools/browser/def',
        config: { fps: 30 },
      };

      trackSetSession('a', ctx1);
      trackSetSession('b', ctx2);
      const values = service.sessionValues();
      expect(values.map((v) => v.port)).toEqual(expect.arrayContaining([9222, 9223]));
    });
  });

  describe('forEachSession', () => {
    it('should iterate over added sessions', () => {
      const ctx = {
        port: 9222,
        browser: {} as unknown as Record<string, unknown>,
        path: '/devtools/browser/abc',
        lastActivity: Date.now(),
        startTime: Date.now(),
        wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/abc',
        config: {},
      };

      trackSetSession('a', ctx);
      trackSetSession('b', ctx);

      const collected: Array<{ id: string; port: number }> = [];
      service.forEachSession((session, id) => {
        if (id === 'a' || id === 'b') {
          collected.push({ id, port: session.port });
        }
      });

      expect(collected).toHaveLength(2);
      expect(collected.map((c) => c.id)).toEqual(expect.arrayContaining(['a', 'b']));
    });
  });

  describe('getSessionStartTime', () => {
    it('should return undefined for non-existent session', () => {
      expect(service.getSessionStartTime('non-existent')).toBeUndefined();
    });

    it('should return startTime from session', () => {
      const now = Date.now();
      trackSetSession('s1', {
        port: 9222,
        browser: {} as unknown as Record<string, unknown>,
        path: '/devtools/browser/abc',
        lastActivity: now,
        startTime: now,
        wsEndpoint: 'ws://127.0.0.1:9222/devtools/browser/abc',
        config: {},
      });
      expect(service.getSessionStartTime('s1')).toBe(now);
    });
  });
});
