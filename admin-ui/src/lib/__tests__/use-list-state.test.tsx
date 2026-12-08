import { fireEvent, render, screen } from '@testing-library/react';
import { RouterProvider, createMemoryRouter, useLocation } from 'react-router-dom';
import { z } from 'zod';
import { describe, expect, it } from 'vitest';
import { useListState } from '../use-list-state';
import { renderWithApp } from '@/test/render';

const listParamsSchema = z.object({
  page: z.coerce.number().int().min(1).catch(1),
  pageSize: z.coerce
    .number()
    .int()
    .pipe(z.union([z.literal(10), z.literal(20), z.literal(50), z.literal(100)]))
    .catch(20),
  q: z.string().trim().max(200).optional().catch(undefined),
});

function Probe() {
  const [params, setParams, reset] = useListState(listParamsSchema);
  const location = useLocation();
  return (
    <div>
      <span data-testid="state">{JSON.stringify(params)}</span>
      <span data-testid="search">{location.search}</span>
      <button type="button" data-testid="set-page" onClick={() => setParams({ page: 2 })}>
        翻页
      </button>
      <button type="button" data-testid="set-q" onClick={() => setParams({ q: 'abc' })}>
        搜索
      </button>
      <button type="button" data-testid="clear-q" onClick={() => setParams({ q: undefined })}>
        清搜索
      </button>
      <button type="button" data-testid="back-to-default" onClick={() => setParams({ page: 1 })}>
        回第一页
      </button>
      <button type="button" data-testid="reset" onClick={() => reset()}>
        清筛选
      </button>
    </div>
  );
}

describe('useListState', () => {
  it('非法值回落成默认值', () => {
    renderWithApp(<Probe />, { route: '/?page=abc&pageSize=999' });
    expect(JSON.parse(screen.getByTestId('state').textContent ?? '{}')).toEqual({
      page: 1,
      pageSize: 20,
      q: undefined,
    });
    expect(screen.getByTestId('search').textContent).toBe('?page=abc&pageSize=999');
  });

  it('setParams 合并更新并保留其它参数', () => {
    renderWithApp(<Probe />, { route: '/?page=2&user=5' });
    fireEvent.click(screen.getByTestId('set-q'));
    expect(screen.getByTestId('search').textContent).toBe('?user=5&page=2&q=abc');
    expect(JSON.parse(screen.getByTestId('state').textContent ?? '{}').q).toBe('abc');
  });

  it('等于默认值的字段不出现在地址栏', () => {
    renderWithApp(<Probe />, { route: '/?page=2' });
    fireEvent.click(screen.getByTestId('back-to-default'));
    expect(screen.getByTestId('search').textContent).toBe('');
  });

  it('把可选筛选置回 undefined 时从地址栏删除', () => {
    renderWithApp(<Probe />, { route: '/?q=x&page=2' });
    fireEvent.click(screen.getByTestId('clear-q'));
    expect(screen.getByTestId('search').textContent).toBe('?page=2');
  });

  it('reset 只删 schema 里声明的键，地址栏里别的参数还在', () => {
    renderWithApp(<Probe />, { route: '/?page=2&q=x&user=5' });
    fireEvent.click(screen.getByTestId('reset'));
    expect(screen.getByTestId('search').textContent).toBe('?user=5');
  });

  it('setParams 用 replace 更新（不产生历史记录）', () => {
    const router = createMemoryRouter([{ path: '*', element: <Probe /> }], { initialEntries: ['/?page=2&user=5'] });
    render(<RouterProvider router={router} />);
    fireEvent.click(screen.getByTestId('set-page'));
    expect(router.state.location.search).toBe('?user=5&page=2');
    expect(router.state.historyAction).toBe('REPLACE');
    expect(JSON.parse(screen.getByTestId('state').textContent ?? '{}').page).toBe(2);
  });
});
