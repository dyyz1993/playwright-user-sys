import { describe, expect, it } from 'vitest';
import { buildManagerBaseUrl, buildQuickStartSnippets, buildWsUrl, getCreditSign } from '../utils';

describe('buildManagerBaseUrl & buildWsUrl', () => {
  it('uses origin when managerUrl is null (https -> wss)', () => {
    expect(buildManagerBaseUrl(null, 'https://console.example.com/')).toBe('https://console.example.com');
    expect(buildWsUrl(null, 'https://console.example.com/')).toBe('wss://console.example.com/ws/connect');
  });

  it('uses page protocol https with managerUrl host:port', () => {
    expect(buildManagerBaseUrl('api.example.com:3000', 'https://console.example.com')).toBe(
      'https://api.example.com:3000'
    );
    expect(buildWsUrl('api.example.com:3000', 'https://console.example.com')).toBe(
      'wss://api.example.com:3000/ws/connect'
    );
  });

  it('uses page protocol http with managerUrl host:port', () => {
    expect(buildManagerBaseUrl('api.example.com:3000', 'http://dev.example.com:5173')).toBe(
      'http://api.example.com:3000'
    );
    expect(buildWsUrl('api.example.com:3000', 'http://dev.example.com:5173')).toBe(
      'ws://api.example.com:3000/ws/connect'
    );
  });
});

describe('getCreditSign', () => {
  it('returns + for recharge and refund, - for use, and empty string for unknown', () => {
    expect(getCreditSign('recharge')).toBe('+');
    expect(getCreditSign('refund')).toBe('+');
    expect(getCreditSign('use')).toBe('-');
    expect(getCreditSign('unknown_action')).toBe('');
  });
});

describe('buildQuickStartSnippets', () => {
  it('replaces baseUrl placeholder and uses YOUR_API_KEY in all three snippets', () => {
    const baseUrl = 'https://api.example.com:3000';
    const snippets = buildQuickStartSnippets(baseUrl);

    for (const code of [snippets.node, snippets.python, snippets.curl]) {
      expect(code).not.toContain('<管理端地址>');
      expect(code).toContain(`${baseUrl}/api/sessions`);
      expect(code).toContain('YOUR_API_KEY');
    }

    expect(snippets.node).toContain("method: 'POST'");
    expect(snippets.node).toContain('chromium.connectOverCDP(data.directUrl ?? data.browserWSEndpoint)');

    expect(snippets.python).toContain('requests.post(');
    expect(snippets.python).toContain("connect_over_cdp(data.get('directUrl') or data['browserWSEndpoint'])");

    expect(snippets.curl).toContain(`curl -X POST '${baseUrl}/api/sessions'`);
    expect(snippets.curl).not.toContain('connect_over_cdp');
  });
});
