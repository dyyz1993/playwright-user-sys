import { describe, expect, it } from 'vitest';
import { absoluteUrl, cn } from '../utils';

describe('cn', () => {
  it('合并多个类名，后者的同类工具类覆盖前者', () => {
    expect(cn('p-2', 'p-4')).toBe('p-4');
    expect(cn('px-2 py-1', 'px-4')).toBe('py-1 px-4');
  });

  it('跳过假值片段', () => {
    const includeHidden = false;
    expect(cn('text-sm', includeHidden && 'hidden', undefined)).toBe('text-sm');
  });
});

describe('absoluteUrl', () => {
  it('把根相对地址拼成当前站点的绝对地址', () => {
    expect(absoluteUrl('/uploads/a.png')).toBe('http://localhost:3000/uploads/a.png');
    expect(absoluteUrl('/screenshots/1.jpg')).toBe('http://localhost:3000/screenshots/1.jpg');
  });

  it('已经是绝对地址的原样保留', () => {
    expect(absoluteUrl('https://example.com/x.png')).toBe('https://example.com/x.png');
  });
});
