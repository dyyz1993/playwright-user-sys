import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const demoPageSource = readFileSync(join(process.cwd(), 'src', 'views', 'pages', 'demo.ejs'), 'utf-8');

/** pagehide 处理器的代码块（从 addEventListener 到它的收尾 `});`） */
function pagehideHandler(): string {
  const start = demoPageSource.indexOf("window.addEventListener('pagehide'");
  expect(start, 'demo 页应有 pagehide 处理器').toBeGreaterThan(-1);
  const end = demoPageSource.indexOf('\n    });', start);
  expect(end, 'pagehide 处理器应能找到收尾的 `});`').toBeGreaterThan(start);
  return demoPageSource.slice(start, end);
}

/**
 * demo 页关闭时要释放会话（DELETE /api/demo/session）。
 * POST /api/demo/session 是「创建会话」的接口，关页面时不能打它。
 */
describe('demo 页关闭时的会话处理（源码契约）', () => {
  it('整页不再用 sendBeacon 打 /api/demo/session（sendBeacon 只能发 POST，打的是创建接口）', () => {
    expect(demoPageSource).not.toContain("sendBeacon('/api/demo/session'");
  });

  it('关页事件用 pagehide，不再用 beforeunload（手机上切后台、杀进程时 beforeunload 经常不触发）', () => {
    expect(demoPageSource).not.toContain("addEventListener('beforeunload'");
    pagehideHandler();
  });

  it('进入往返缓存（event.persisted 为 true）时直接返回：不释放会话、不清定时器（页面会被原样恢复）', () => {
    const handler = pagehideHandler();
    const guard = handler.indexOf('if (event.persisted) return;');

    expect(guard, '处理器里应有 event.persisted 的判断').toBeGreaterThan(-1);
    // 它必须是第一条语句，之后才轮到释放会话和 cleanup()
    const beforeGuard = handler
      .slice(handler.indexOf('{') + 1, guard)
      .replace(/\/\/[^\n]*/g, '')
      .trim();
    expect(beforeGuard, 'event.persisted 的判断前面不能有别的语句').toBe('');
    expect(handler.indexOf("fetch('/api/demo/session'")).toBeGreaterThan(guard);
    expect(handler.indexOf('cleanup();')).toBeGreaterThan(guard);
  });

  it('真正关页面时用 fetch keepalive 发 DELETE 释放会话', () => {
    const handler = pagehideHandler();

    expect(handler).toContain("fetch('/api/demo/session'");
    expect(handler).toContain("method: 'DELETE'");
    expect(handler).toContain('keepalive: true');
  });
});
