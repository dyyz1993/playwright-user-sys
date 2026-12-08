import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { sessionListParamsSchema } from '../schemas';
import {
  buildConnectionInfo,
  canOpenViewer,
  canPollSessions,
  canReleaseSession,
  isSessionActive,
  maskSessionOptions,
  pickReleasableSessionIds,
  sessionPollInterval,
  toSessionDateParams,
  toSessionListQuery,
  toSessionStatsQuery,
} from '../utils';

describe('sessions utils', () => {
  describe('status predicates', () => {
    it('isSessionActive returns true only for created and connected', () => {
      expect(isSessionActive('created')).toBe(true);
      expect(isSessionActive('connected')).toBe(true);
      expect(isSessionActive('disconnected')).toBe(false);
      expect(isSessionActive('completed')).toBe(false);
      expect(isSessionActive('expired')).toBe(false);
      expect(isSessionActive('error')).toBe(false);
      expect(isSessionActive('unknown')).toBe(false);
    });

    it('canOpenViewer returns true for created, connected, disconnected only', () => {
      expect(canOpenViewer('created')).toBe(true);
      expect(canOpenViewer('connected')).toBe(true);
      expect(canOpenViewer('disconnected')).toBe(true);
      expect(canOpenViewer('completed')).toBe(false);
      expect(canOpenViewer('expired')).toBe(false);
      expect(canOpenViewer('error')).toBe(false);
      expect(canOpenViewer('unknown')).toBe(false);
    });

    it('canReleaseSession returns true for created, connected, disconnected, error only', () => {
      expect(canReleaseSession('created')).toBe(true);
      expect(canReleaseSession('connected')).toBe(true);
      expect(canReleaseSession('disconnected')).toBe(true);
      expect(canReleaseSession('error')).toBe(true);
      expect(canReleaseSession('completed')).toBe(false);
      expect(canReleaseSession('expired')).toBe(false);
      expect(canReleaseSession('unknown')).toBe(false);
    });
  });

  describe('pickReleasableSessionIds', () => {
    it('picks releasable IDs in order, deduplicates, and ignores completed/expired', () => {
      const rows = [
        { id: 's-1', status: 'connected' },
        { id: 's-2', status: 'completed' },
        { id: 's-3', status: 'disconnected' },
        { id: 's-4', status: 'expired' },
        { id: 's-5', status: 'error' },
      ];
      expect(pickReleasableSessionIds(['s-3', 's-2', 's-1', 's-3', 's-5', 's-4'], rows)).toEqual(['s-3', 's-1', 's-5']);
      expect(pickReleasableSessionIds(['s-2', 's-4'], rows)).toEqual([]);
    });
  });

  describe('polling helpers (AC-sessions-33, AC-sessions-52)', () => {
    it('canPollSessions requires autoRefresh=true, mutationPending=false, hasError=false', () => {
      expect(canPollSessions({ autoRefresh: false, mutationPending: false, hasError: false })).toBe(false);
      expect(canPollSessions({ autoRefresh: true, mutationPending: false, hasError: false })).toBe(true);
      expect(canPollSessions({ autoRefresh: true, mutationPending: true, hasError: false })).toBe(false);
      expect(canPollSessions({ autoRefresh: true, mutationPending: false, hasError: true })).toBe(false);
    });

    it('sessionPollInterval returns 15000 when statsActive or listHasActive, else 60000', () => {
      expect(sessionPollInterval({ statsActive: true, listHasActive: false })).toBe(15_000);
      expect(sessionPollInterval({ statsActive: false, listHasActive: true })).toBe(15_000);
      expect(sessionPollInterval({ statsActive: true, listHasActive: true })).toBe(15_000);
      expect(sessionPollInterval({ statsActive: false, listHasActive: false })).toBe(60_000);
    });
  });

  describe('toSessionDateParams (AC-sessions-49)', () => {
    beforeEach(() => {
      vi.useFakeTimers();
      vi.setSystemTime(new Date('2026-12-07T02:30:00.000Z'));
    });

    afterEach(() => {
      vi.useRealTimers();
    });

    it('maps presets directly without computing dates', () => {
      expect(toSessionDateParams('all', undefined, undefined)).toEqual({});
      expect(toSessionDateParams('today', undefined, undefined)).toEqual({ dateRange: 'today' });
      expect(toSessionDateParams('yesterday', undefined, undefined)).toEqual({ dateRange: 'yesterday' });
      expect(toSessionDateParams('week', undefined, undefined)).toEqual({ dateRange: 'week' });
      expect(toSessionDateParams('month', undefined, undefined)).toEqual({ dateRange: 'month' });
    });

    it('maps custom dates to local start-of-day and end-of-day ISO timestamps', () => {
      const res = toSessionDateParams('custom', '2026-12-01', '2026-12-07');
      expect(res.startDate).toBe(new Date(2026, 11, 1, 0, 0, 0, 0).toISOString());
      expect(res.endDate).toBe(new Date(2026, 11, 7, 23, 59, 59, 999).toISOString());
      expect('dateRange' in res).toBe(false);
    });

    it('returns undefined fields for empty custom dates', () => {
      expect(toSessionDateParams('custom', '', '')).toEqual({
        startDate: undefined,
        endDate: undefined,
      });
    });
  });

  describe('toSessionListQuery & toSessionStatsQuery (AC-sessions-50)', () => {
    it('omits undefined optional filters and maps pageSize/q/machine/sort', () => {
      const defaults = sessionListParamsSchema.parse({});
      const defaultList = toSessionListQuery(defaults);
      expect(defaultList).toEqual({
        page: 1,
        limit: 20,
        sort: 'created_at',
        order: 'desc',
      });
      expect('status' in defaultList).toBe(false);
      expect('userId' in defaultList).toBe(false);
      expect('search' in defaultList).toBe(false);
      expect('machineId' in defaultList).toBe(false);

      const full = sessionListParamsSchema.parse({
        page: 2,
        pageSize: 50,
        status: 'active',
        userId: '42',
        q: 'zhang',
        machine: 'machine-1',
        dateRange: 'week',
        sort: 'updated_at',
        order: 'asc',
      });
      expect(toSessionListQuery(full)).toEqual({
        page: 2,
        limit: 50,
        sort: 'updated_at',
        order: 'asc',
        status: 'active',
        userId: 42,
        search: 'zhang',
        machineId: 'machine-1',
        dateRange: 'week',
      });
    });

    it('toSessionStatsQuery only includes date params and never status/userId/page/sort', () => {
      const full = sessionListParamsSchema.parse({
        page: 2,
        pageSize: 50,
        status: 'active',
        userId: '42',
        q: 'zhang',
        machine: 'machine-1',
        dateRange: 'month',
        sort: 'updated_at',
        order: 'asc',
      });
      const statsQuery = toSessionStatsQuery(full);
      expect(statsQuery).toEqual({ dateRange: 'month' });
      expect('status' in statsQuery).toBe(false);
      expect('userId' in statsQuery).toBe(false);
      expect('page' in statsQuery).toBe(false);
      expect('sort' in statsQuery).toBe(false);
      expect('search' in statsQuery).toBe(false);
      expect('machineId' in statsQuery).toBe(false);
    });
  });

  describe('buildConnectionInfo (AC-sessions-65)', () => {
    it('builds all 6 rows using managerUrl and page protocol', () => {
      const info = buildConnectionInfo(
        {
          id: '550e8400-e29b-41d4-a716-446655440000',
          machine_ip: '192.0.2.10',
          machine_proxy_port: 3000,
          port: 9222,
        },
        'manager.example.com:3000'
      );
      expect(info).toEqual({
        wsUrl: 'ws://manager.example.com:3000/ws/connect?sessionId=550e8400-e29b-41d4-a716-446655440000',
        httpProxyUrl: 'http://192.0.2.10:9222',
        apiEndpointDisplay: 'GET /api/sessions/550e8400-e29b-41d4-a716-446655440000',
        apiEndpointCopy: '/api/sessions/550e8400-e29b-41d4-a716-446655440000',
        machineIp: '192.0.2.10',
        proxyPort: '3000',
        sessionPort: '9222',
      });
    });

    it('uses wss when managerUrl has https protocol and falls back to origin when managerUrl is null', () => {
      const httpsInfo = buildConnectionInfo(
        { id: 'sess-1', machine_ip: null, machine_proxy_port: null, port: null },
        'https://browser.example.com'
      );
      expect(httpsInfo.wsUrl).toBe('wss://browser.example.com/ws/connect?sessionId=sess-1');
      expect(httpsInfo.httpProxyUrl).toBeNull();
      expect(httpsInfo.machineIp).toBeNull();
      expect(httpsInfo.proxyPort).toBeNull();
      expect(httpsInfo.sessionPort).toBeNull();

      const fallbackInfo = buildConnectionInfo(
        { id: 'sess-2', machine_ip: '192.0.2.11', machine_proxy_port: 3000, port: null },
        null
      );
      expect(fallbackInfo.wsUrl).toMatch(/^wss?:\/\/.+\/ws\/connect\?sessionId=sess-2$/);
      expect(fallbackInfo.httpProxyUrl).toBeNull();
      expect(fallbackInfo.machineIp).toBe('192.0.2.11');
      expect(fallbackInfo.proxyPort).toBe('3000');
      expect(fallbackInfo.sessionPort).toBeNull();
    });
  });

  describe('maskSessionOptions (AC-sessions-71)', () => {
    it('redacts storageState, cookies, and localStorage without mutating other fields', () => {
      const raw = {
        viewport: { width: 1280, height: 720 },
        timezone: 'Asia/Shanghai',
        storageState: {
          cookies: [
            { name: 'sid', value: 'cookie-value-must-not-show', domain: 'example.com', path: '/' },
            { name: 'a', value: 'b', domain: 'example.com', path: '/' },
            { name: 'c', value: 'd', domain: 'example.com', path: '/' },
          ],
          origins: [
            { origin: 'https://a.example.com', localStorage: [{ name: 'k', value: 'secret' }] },
            { origin: 'https://b.example.com', localStorage: [] },
          ],
        },
        cookies: { token: 'secret-token', pref: 'dark' },
        localStorage: { auth: 'secret-auth' },
      };

      const masked = maskSessionOptions(raw);
      expect(masked).toEqual({
        viewport: { width: 1280, height: 720 },
        timezone: 'Asia/Shanghai',
        storageState: {
          cookies: '〔已隐藏，3 条〕',
          origins: '〔已隐藏，2 项〕',
        },
        cookies: '〔已隐藏，2 条〕',
        localStorage: '〔已隐藏，1 条〕',
      });
      expect(JSON.stringify(masked)).not.toContain('cookie-value-must-not-show');
      expect(JSON.stringify(masked)).not.toContain('secret-token');
      expect(JSON.stringify(masked)).not.toContain('secret-auth');
    });

    it('returns null when options is null or undefined', () => {
      expect(maskSessionOptions(null)).toBeNull();
      expect(maskSessionOptions(undefined)).toBeNull();
    });
  });
});
