import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ColumnDef } from '@tanstack/react-table';
import { DataTable } from '../DataTable';

type Row = { id: string; name: string };

const ROWS: Row[] = [
  { id: '1', name: 'Alice' },
  { id: '2', name: 'Bob' },
];

/**
 * 模拟页面组件对 DataTable 的常见写法：columns 在组件体内声明、不包 useMemo，
 * 每次渲染都是新的数组与新的函数型 cell。MachinesTable / SessionsTable 就是这种写法。
 */
function TableFixture(props: { rows: Row[]; refetching?: boolean }) {
  const columns: ColumnDef<Row, unknown>[] = [
    {
      id: 'name',
      header: () => '名称',
      accessorKey: 'name',
    },
    {
      id: 'action',
      header: '操作',
      cell: (ctx) => (
        <button type="button" data-testid={`row-btn-${ctx.row.original.id}`}>
          {`操作-${ctx.row.original.id}`}
        </button>
      ),
    },
  ];
  return (
    <DataTable
      columns={columns}
      data={props.rows}
      getRowId={(r) => r.id}
      isPending={false}
      error={null}
      emptyTitle="空"
      sort={null}
      onSortChange={vi.fn()}
      selectedIds={[]}
      onSelectedIdsChange={vi.fn()}
      isRefetching={props.refetching}
      testId="fixture-table"
    />
  );
}

describe('DataTable 渲染稳定性', () => {
  it('父组件重渲染后行内控件焦点保持在同一个 DOM 节点', () => {
    const view = render(<TableFixture rows={ROWS} />);
    const button = screen.getByTestId('row-btn-1');
    button.focus();
    expect(document.activeElement).toBe(button);

    // 模拟轮询 / 任意 query 更新触发的一次重渲染（isRefetching 变化）
    view.rerender(<TableFixture rows={ROWS} refetching />);
    expect(document.activeElement).toBe(button);

    view.rerender(<TableFixture rows={ROWS} />);
    expect(document.activeElement).toBe(button);
  });

  it('数据更新后单元格内容正常刷新', () => {
    const view = render(<TableFixture rows={[{ id: '1', name: '旧名' }]} />);
    expect(screen.getByText('旧名')).toBeInTheDocument();

    view.rerender(<TableFixture rows={[{ id: '1', name: '新名' }]} />);
    expect(screen.getByText('新名')).toBeInTheDocument();
    expect(screen.queryByText('旧名')).not.toBeInTheDocument();
    // 行内按钮仍然渲染且可聚焦
    expect(screen.getByTestId('row-btn-1')).toBeInTheDocument();
  });

  it('函数型 header 渲染正常且随重渲染保持内容', () => {
    const view = render(<TableFixture rows={ROWS} />);
    expect(screen.getByText('名称')).toBeInTheDocument();
    expect(screen.getByText('操作')).toBeInTheDocument();

    view.rerender(<TableFixture rows={ROWS} refetching />);
    expect(screen.getByText('名称')).toBeInTheDocument();
    expect(screen.getByText('操作')).toBeInTheDocument();
  });
});
