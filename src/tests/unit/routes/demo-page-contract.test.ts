import { describe, it, expect } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const demoPageSource = readFileSync(join(process.cwd(), 'src', 'views', 'pages', 'demo.ejs'), 'utf-8');

/** beforeunload 处理器的代码块（从 addEventListener 到它的收尾 `});`） */
function beforeunloadHandler(): string {
  const start = demoPageSource.indexOf("window.addEventListener('beforeunload'");
  expect(start, 'demo 页应保留 beforeunload 处理器').toBeGreaterThan(-1);
  const end = demoPageSource.indexOf('\n    });', start);
  expect(end, 'beforeunload 处理器应能找到收尾的 `});`').toBeGreaterThan(start);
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

  it('beforeunload 里用 fetch keepalive 发 DELETE 释放会话', () => {
    const handler = beforeunloadHandler();

    expect(handler).toContain("fetch('/api/demo/session'");
    expect(handler).toContain("method: 'DELETE'");
    expect(handler).toContain('keepalive: true');
  });
});
