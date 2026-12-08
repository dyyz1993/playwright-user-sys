import { afterEach, describe, expect, it } from 'vitest';
import { loadSetting, saveSetting } from '../storage';

afterEach(() => {
  localStorage.clear();
});

describe('loadSetting / saveSetting', () => {
  it('存取往返', () => {
    saveSetting('theme', 'dark');
    expect(loadSetting('theme')).toBe('dark');
  });

  it('写入时带 pus-admin. 前缀', () => {
    saveSetting('theme', 'light');
    expect(localStorage.getItem('pus-admin.theme')).toBe('light');
    expect(localStorage.getItem('theme')).toBe(null);
  });

  it('覆盖旧值', () => {
    saveSetting('theme', 'dark');
    saveSetting('theme', 'light');
    expect(loadSetting('theme')).toBe('light');
  });

  it('没有的键返回 null', () => {
    expect(loadSetting('missing')).toBe(null);
  });
});
