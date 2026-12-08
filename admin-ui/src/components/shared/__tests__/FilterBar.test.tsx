import { render, screen } from '@testing-library/react';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { DateRangeSelect, SelectFilter } from '../FilterBar';

describe('FilterBar accessibility and SelectContent positioning', () => {
  const originalResizeObserver = globalThis.ResizeObserver;
  const originalScrollIntoView = Element.prototype.scrollIntoView;

  beforeAll(() => {
    if (typeof globalThis.ResizeObserver === 'undefined') {
      class ResizeObserverStub {
        observe() {}
        unobserve() {}
        disconnect() {}
      }
      Object.defineProperty(globalThis, 'ResizeObserver', {
        value: ResizeObserverStub,
        configurable: true,
      });
    }
    if (typeof Element.prototype.scrollIntoView !== 'function') {
      Element.prototype.scrollIntoView = vi.fn();
    }
  });

  afterAll(() => {
    if (originalResizeObserver === undefined) {
      Reflect.deleteProperty(globalThis, 'ResizeObserver');
    } else {
      globalThis.ResizeObserver = originalResizeObserver;
    }
    Element.prototype.scrollIntoView = originalScrollIntoView;
  });

  it('SelectFilter combobox exposes non-empty aria-label matching visible text', () => {
    const options = [
      { value: undefined, label: '全部' },
      { value: 'admin' as const, label: '管理员', count: 2 },
    ];

    const { rerender } = render(
      <SelectFilter label="角色" value={undefined} onChange={vi.fn()} options={options} testId="role-filter" />
    );

    const trigger = screen.getByRole('combobox');
    expect(trigger).toHaveAttribute('aria-label', '角色：全部');
    expect(trigger.textContent).toContain('角色：全部');

    rerender(<SelectFilter label="角色" value="admin" onChange={vi.fn()} options={options} testId="role-filter" />);
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-label', '角色：管理员');

    rerender(
      <SelectFilter
        label="状态"
        value={undefined}
        onChange={vi.fn()}
        options={[{ value: 'active', label: '正常' }]}
        placeholder="不限"
        testId="status-filter"
      />
    );
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-label', '状态：不限');
  });

  it('DateRangeSelect combobox exposes non-empty aria-label containing visible text', () => {
    const { rerender } = render(<DateRangeSelect value="all" onChange={vi.fn()} testId="date-filter" />);

    const trigger = screen.getByRole('combobox');
    expect(trigger).toHaveAttribute('aria-label', '日期范围：全部时间');
    expect(trigger.textContent).toContain('全部时间');

    rerender(<DateRangeSelect value="week" onChange={vi.fn()} testId="date-filter" />);
    const updated = screen.getByRole('combobox');
    expect(updated).toHaveAttribute('aria-label', '日期范围：最近 7 天');
    expect(updated.textContent).toContain('最近 7 天');
  });

  it('SelectContent defaults to position="popper" so menus anchor below trigger', () => {
    render(
      <Select open value="a" onValueChange={vi.fn()}>
        <SelectTrigger aria-label="测试下拉：选项 A">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          <SelectItem value="a">选项 A</SelectItem>
        </SelectContent>
      </Select>
    );

    const content = document.querySelector('[data-slot="select-content"]');
    expect(content).not.toBeNull();
    expect(content?.className).toContain('data-[side=bottom]:translate-y-1');
    expect(document.querySelector('[data-radix-popper-content-wrapper]')).not.toBeNull();
  });
});
