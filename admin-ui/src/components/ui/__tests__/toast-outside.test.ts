import { afterEach, describe, expect, it, vi } from 'vitest';
import { ignoreToastOutside } from '../toast-outside';

let mountedToaster: HTMLElement | null = null;

function mountWithToaster(): HTMLElement {
  const toaster = document.createElement('div');
  toaster.setAttribute('data-sonner-toaster', '');
  const inner = document.createElement('button');
  toaster.appendChild(inner);
  document.body.appendChild(toaster);
  mountedToaster = toaster;
  return inner;
}

afterEach(() => {
  mountedToaster?.remove();
  mountedToaster = null;
});

describe('ignoreToastOutside', () => {
  it('事件目标在 Toast 容器里 → 阻止默认行为', () => {
    const inner = mountWithToaster();
    const preventDefault = vi.fn();
    ignoreToastOutside({ detail: { originalEvent: { target: inner } }, preventDefault });
    expect(preventDefault).toHaveBeenCalledTimes(1);
  });

  it('事件目标在外面 → 不阻止', () => {
    mountWithToaster();
    const outside = document.createElement('div');
    document.body.appendChild(outside);
    const preventDefault = vi.fn();
    ignoreToastOutside({ detail: { originalEvent: { target: outside } }, preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
    outside.remove();
  });

  it('事件目标为空 → 不阻止', () => {
    const preventDefault = vi.fn();
    ignoreToastOutside({ detail: { originalEvent: { target: null } }, preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
  });

  it('页面上没有 Toaster → 不阻止', () => {
    const target = document.createElement('div');
    document.body.appendChild(target);
    const preventDefault = vi.fn();
    ignoreToastOutside({ detail: { originalEvent: { target } }, preventDefault });
    expect(preventDefault).not.toHaveBeenCalled();
    target.remove();
  });
});
