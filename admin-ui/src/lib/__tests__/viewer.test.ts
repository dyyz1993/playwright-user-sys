import { afterEach, describe, expect, it, vi } from 'vitest';
import { openViewer, viewerUrl } from '../viewer';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('viewerUrl', () => {
  it('拼接查看器地址，带 autoConnect=1', () => {
    expect(viewerUrl('s1')).toBe('/chrome-viewer/index.html?sessionId=s1&autoConnect=1');
  });

  it('会话 ID 做 URL 编码', () => {
    expect(viewerUrl('a b&c=d')).toBe('/chrome-viewer/index.html?sessionId=a%20b%26c%3Dd&autoConnect=1');
  });
});

describe('openViewer', () => {
  it('新标签页打开，不带 opener', () => {
    const open = vi.fn();
    vi.stubGlobal('window', { open });
    openViewer('s1');
    expect(open).toHaveBeenCalledTimes(1);
    expect(open).toHaveBeenCalledWith(viewerUrl('s1'), '_blank', 'noopener,noreferrer');
  });
});
