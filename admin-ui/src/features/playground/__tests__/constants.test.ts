import { describe, expect, it } from 'vitest';
import { PLAYGROUND_ENDPOINTS } from '../api';
import {
  AUTH_MODE_LABEL,
  DEFAULT_ENDPOINT_ID,
  ENDPOINT_GROUPS,
  ENDPOINT_GROUP_LABEL,
  ENDPOINT_METHOD_TONE,
  LIVE_POLL_INTERVAL_MS,
  NO_API_KEY_USER_OPTION,
  SESSION_TERMINAL_STATUSES,
} from '../constants';
import type { PlaygroundGroup, PlaygroundMethod } from '../types';

/** 设计里的分组顺序和每组的端点数：认证 2、会话 5、当前用户 2、文件 2 */
const GROUP_SIZES: Record<PlaygroundGroup, number> = { auth: 2, sessions: 5, me: 2, files: 2 };

describe('端点目录的常量约束', () => {
  it('id 不重复', () => {
    const ids = PLAYGROUND_ENDPOINTS.map((endpoint) => endpoint.id);
    expect(new Set(ids).size).toBe(ids.length);
  });

  it('每个端点的 group 都在 ENDPOINT_GROUPS 里，四个分组的数量是 2 / 5 / 2 / 2', () => {
    for (const endpoint of PLAYGROUND_ENDPOINTS) {
      expect(ENDPOINT_GROUPS).toContain(endpoint.group);
    }
    expect(ENDPOINT_GROUPS).toEqual(['auth', 'sessions', 'me', 'files']);
    for (const group of ENDPOINT_GROUPS) {
      expect(PLAYGROUND_ENDPOINTS.filter((endpoint) => endpoint.group === group)).toHaveLength(GROUP_SIZES[group]);
    }
  });

  it('path 都以 /api/ 开头', () => {
    for (const endpoint of PLAYGROUND_ENDPOINTS) {
      expect(endpoint.path.startsWith('/api/')).toBe(true);
    }
  });

  it('路径里的 {name} 都能在 params 里找到，params 里也没有路径用不到的', () => {
    for (const endpoint of PLAYGROUND_ENDPOINTS) {
      const names = [...endpoint.path.matchAll(/\{([a-zA-Z0-9_]+)\}/g)].map((match) => match[1]);
      expect(endpoint.params.map((param) => param.name)).toEqual(names);
    }
  });

  it('DEFAULT_ENDPOINT_ID 存在于目录里', () => {
    expect(PLAYGROUND_ENDPOINTS.some((endpoint) => endpoint.id === DEFAULT_ENDPOINT_ID)).toBe(true);
    expect(DEFAULT_ENDPOINT_ID).toBe('auth-verify');
  });

  it('每种方法的 tone 都有定义', () => {
    const methods: PlaygroundMethod[] = ['GET', 'POST', 'PUT', 'DELETE'];
    for (const method of methods) {
      expect(ENDPOINT_METHOD_TONE[method]).toBeDefined();
    }
    expect(ENDPOINT_METHOD_TONE).toEqual({ GET: 'success', POST: 'info', PUT: 'warning', DELETE: 'error' });
  });
});

describe('文案常量', () => {
  it('四个分组的名称', () => {
    expect(ENDPOINT_GROUP_LABEL).toEqual({ auth: '认证', sessions: '会话', me: '当前用户', files: '文件' });
  });

  it('两种鉴权方式的名称', () => {
    expect(AUTH_MODE_LABEL).toEqual({ apiKey: 'API Key', cookie: '登录态' });
  });
});

describe('实时画面面板的常量', () => {
  it('LIVE_POLL_INTERVAL_MS 是 10 秒（AC-playground-86）', () => {
    expect(LIVE_POLL_INTERVAL_MS).toBe(10_000);
  });

  it('会话的三个终态与后端一致（AC-playground-78、87）', () => {
    expect([...SESSION_TERMINAL_STATUSES]).toEqual(['completed', 'expired', 'error']);
  });

  it('身份选择器里没有 Key 的用户的标注文案（AC-playground-59）', () => {
    expect(NO_API_KEY_USER_OPTION).toBe('没有 API Key');
  });
});
