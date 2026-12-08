import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const viewerSource = readFileSync(join(process.cwd(), 'public', 'chrome-viewer', 'app.js'), 'utf-8');

describe('chrome viewer auto-connect contract', () => {
  it('no longer appends the token query parameter by hand', () => {
    // token 留空时走同源登录 Cookie，地址里不能出现空 token；拼接改用 URLSearchParams，
    // 不允许再出现 '?token=' + 的手工拼接（07 第 6 节第 2 条）
    expect(viewerSource).not.toContain("'?token=' +");
    expect(viewerSource).toContain('URLSearchParams');
  });

  it('allows an empty token in the connection form', () => {
    // token 可留空：不能再有「缺少 token 或 apiKey」的拦截（07 第 6 节第 1 条）；
    // HTML 里 token 输入框的 required 也要在脚本里关掉，否则浏览器在 submit 前就拦下空值
    expect(viewerSource).not.toContain('缺少 token 或 apiKey');
    expect(viewerSource).toContain('elements.token.required = false;');
  });

  it('checks the same-origin login state before auto-connecting without a token', () => {
    // autoConnect=1 且没有 token：先请求同源的 GET /api/auth/me，401 不发起 WebSocket（07 第 6 节第 3 条）
    expect(viewerSource).toContain('/api/auth/me');
    expect(viewerSource).toContain('登录已失效，请重新登录后再打开');
    expect(viewerSource).toContain("params.get('autoConnect') === '1'");
  });

  it('shows a generic message when the websocket closes before it opened', () => {
    // 握手被拒时浏览器只收到 code 1006，分不出 401 / 403 / 410 / 503，只能笼统提示（07 第 6 节第 3 条）
    expect(viewerSource).toContain('无法连接：登录可能已失效，或者机器不在线');
  });

  it('keeps the existing session-scoped stream and events websocket paths', () => {
    // 旧用法不变：地址仍按 sessionId 拼 /stream 与 /events 两条通道
    expect(viewerSource).toContain("'/ws/' + encodeURIComponent(elements.sessionId.value.trim()) + '/stream'");
    expect(viewerSource).toContain("'/ws/' + encodeURIComponent(elements.sessionId.value.trim()) + '/events'");
    expect(viewerSource).toContain("params.get('sessionId')");
    expect(viewerSource).toContain("params.get('token')");
  });
});
