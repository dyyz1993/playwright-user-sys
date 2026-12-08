import { afterEach, describe, expect, it, vi } from 'vitest';
import { reloadPage } from '../reload';

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('reloadPage', () => {
  it('调用 window.location.reload，且只调一次', () => {
    const reload = vi.fn();
    vi.stubGlobal('window', { location: { reload } });
    reloadPage();
    expect(reload).toHaveBeenCalledTimes(1);
    expect(reload).toHaveBeenCalledWith();
  });
});
