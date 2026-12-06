import { describe, it, expect } from 'vitest';
import { SessionStatus } from '../../../shared/types/index.js';
import {
  buildSessionEndedResponse,
  classifySessionEnd,
  formatHttpResponse,
  isSensitiveQueryKey,
  toHeaderValue,
} from '../../../shared/utils/session-ended.js';

describe('classifySessionEnd：按管理端库里的状态判断「是否已明确结束」', () => {
  const KEEPALIVE = 600_000;
  const NOW = 1_700_000_000_000;

  it.each([SessionStatus.EXPIRED, SessionStatus.ERROR, SessionStatus.COMPLETED])('终态 %s → 已结束', (status) => {
    expect(classifySessionEnd(status, null, null, NOW)).toEqual({
      ended: true,
      status,
      because: 'terminal_status',
    });
  });

  it('disconnected 超过保活期 → 已结束（边界：正好等于保活期算结束）', () => {
    const at = new Date(NOW - KEEPALIVE - 1);
    expect(classifySessionEnd(SessionStatus.DISCONNECTED, at, KEEPALIVE, NOW)).toEqual({
      ended: true,
      status: SessionStatus.DISCONNECTED,
      because: 'keepalive_expired',
    });
    expect(classifySessionEnd(SessionStatus.DISCONNECTED, new Date(NOW - KEEPALIVE), KEEPALIVE, NOW).ended).toBe(true);
  });

  it('disconnected 还在保活期内 → 没结束', () => {
    expect(classifySessionEnd(SessionStatus.DISCONNECTED, new Date(NOW - KEEPALIVE + 1), KEEPALIVE, NOW)).toEqual({
      ended: false,
    });
  });

  it('拿不准一律没结束：保活期未知 / 非法、断开时间缺失 / 非法、状态未知', () => {
    expect(classifySessionEnd(SessionStatus.DISCONNECTED, new Date(NOW - 1), null, NOW).ended).toBe(false);
    expect(classifySessionEnd(SessionStatus.DISCONNECTED, new Date(NOW - 1), 0, NOW).ended).toBe(false);
    expect(classifySessionEnd(SessionStatus.DISCONNECTED, new Date(NOW - 1), Number.NaN, NOW).ended).toBe(false);
    expect(classifySessionEnd(SessionStatus.DISCONNECTED, null, KEEPALIVE, NOW).ended).toBe(false);
    expect(classifySessionEnd(SessionStatus.DISCONNECTED, 'garbage', KEEPALIVE, NOW).ended).toBe(false);
    expect(classifySessionEnd('something-new', new Date(0), KEEPALIVE, NOW)).toEqual({ ended: false });
    expect(classifySessionEnd(undefined, undefined, undefined, NOW)).toEqual({ ended: false });
  });

  it('created / connected → 没结束', () => {
    expect(classifySessionEnd(SessionStatus.CREATED, null, KEEPALIVE, NOW).ended).toBe(false);
    expect(classifySessionEnd(SessionStatus.CONNECTED, null, KEEPALIVE, NOW).ended).toBe(false);
  });
});

describe('buildSessionEndedResponse / formatHttpResponse', () => {
  it('机器端信号：410、头和正文的约定', () => {
    const response = buildSessionEndedResponse({ kind: 'session_not_found', sessionId: 'sid-1' });
    const text = formatHttpResponse(response);

    expect(text.startsWith('HTTP/1.1 410 Gone\r\n')).toBe(true);
    expect(text).toContain('X-Session-Ended: session_not_found\r\n');
    expect(text).toContain('X-Session-Id: sid-1\r\n');
    expect(text).not.toContain('X-Session-Status');
    const body = JSON.parse(text.split('\r\n\r\n')[1]);
    expect(body).toEqual({
      error: 'session_not_found',
      message: '会话不存在或已结束，请重新创建会话',
      sessionId: 'sid-1',
    });
    expect(response.headers['Content-Length']).toBe(String(Buffer.byteLength(response.body)));
  });

  it('管理端信号：带终态和原因', () => {
    const response = buildSessionEndedResponse({
      kind: 'session_ended',
      sessionId: 'sid-1',
      status: SessionStatus.ERROR,
      reason: 'idle_timeout',
    });

    expect(response.headers).toMatchObject({
      'X-Session-Ended': 'session_ended',
      'X-Session-Status': 'error',
      'X-Session-Reason': 'idle_timeout',
    });
    expect(JSON.parse(response.body)).toEqual({
      error: 'session_ended',
      message: '会话已结束，不能重连，请重新创建会话',
      sessionId: 'sid-1',
      status: 'error',
      reason: 'idle_timeout',
    });
  });

  it('头值只留可见 ASCII 且有长度上限：中文、换行不会进到响应头里', () => {
    // 控制字符去掉，中文逐字换成 ?
    expect(toHeaderValue('浏览器\r\nX-Injected: 1')).toBe('???X-Injected: 1');
    expect(toHeaderValue('a\r\nb')).toBe('ab');
    expect(toHeaderValue('ok reason')).toBe('ok reason');
    expect(toHeaderValue('x'.repeat(1000))).toHaveLength(200);
    expect(toHeaderValue('')).toBe('?');
  });

  it('会话 id 里带换行时进不了头', () => {
    const response = buildSessionEndedResponse({ kind: 'session_not_found', sessionId: 'a\r\nX-Evil: 1' });

    // 换行被去掉：头里不会再多出一行
    expect(response.headers['X-Session-Id']).toBe('aX-Evil: 1');
    const headerLines = formatHttpResponse(response).split('\r\n\r\n')[0].split('\r\n');
    expect(headerLines).toHaveLength(6);
    expect(headerLines.some((line) => line.startsWith('X-Evil'))).toBe(false);
  });
});

describe('isSensitiveQueryKey', () => {
  it('凭证类键名（不区分大小写和 - / _）', () => {
    expect(isSensitiveQueryKey('apiKey')).toBe(true);
    expect(isSensitiveQueryKey('API_KEY')).toBe(true);
    expect(isSensitiveQueryKey('token')).toBe(true);
    expect(isSensitiveQueryKey('password')).toBe(true);
    expect(isSensitiveQueryKey('sessionId')).toBe(false);
    expect(isSensitiveQueryKey('width')).toBe(false);
  });
});
