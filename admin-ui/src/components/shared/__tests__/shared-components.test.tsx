import { screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithApp } from '@/test/render';
import { AppPage } from '../AppPage';
import { ApiKeyField } from '../ApiKeyField';
import { BatchActionBar } from '../BatchActionBar';
import { BatchResultDialog } from '../BatchResultDialog';
import { CodeBlock } from '../CodeBlock';
import { CopyButton } from '../CopyButton';
import { DataTable } from '../DataTable';
import { DataTablePagination } from '../DataTablePagination';
import { DetailDrawer } from '../DetailDrawer';
import { EmptyState } from '../EmptyState';
import { ErrorState } from '../ErrorState';
import { DateRangeSelect, FilterBar, SearchInput, SelectFilter } from '../FilterBar';
import { KeyValueList } from '../KeyValueList';
import { PageSkeleton } from '../PageSkeleton';
import { QuickCreateUserDialog } from '../QuickCreateUserDialog';
import { RelativeTime } from '../RelativeTime';
import { RouteProgress } from '../RouteProgress';
import { StatCard } from '../StatCard';
import { StatusBadge } from '../StatusBadge';
import { TableSkeleton } from '../TableSkeleton';
import { UserAvatar } from '../UserAvatar';

describe('shared components', () => {
  it('renders display components cleanly', () => {
    renderWithApp(
      <AppPage title="标题" description="说明" actions={<button type="button">操作</button>} testId="page">
        <StatCard label="总数" value={123} hint="说明" />
        <StatCard label="加载" value={0} loading />
        <StatusBadge tone="success">正常</StatusBadge>
        <EmptyState title="暂无数据" description="去创建" />
        <ErrorState title="出错" message="失败详情" onRetry={vi.fn()} />
        <ErrorState compact message="紧凑错误" onRetry={vi.fn()} />
        <KeyValueList items={[{ label: '用户', value: 'admin' }]} />
        <RelativeTime value={new Date().toISOString()} />
        <CodeBlock code="const x = 1;" language="ts" />
        <UserAvatar username="admin" />
        <UserAvatar username={null} size="sm" />
        <TableSkeleton rows={3} />
        <PageSkeleton testId="page-skel" />
        <RouteProgress navigating={false} />
      </AppPage>
    );
    expect(screen.getByTestId('page')).toBeInTheDocument();
    expect(screen.getByText('暂无数据')).toBeInTheDocument();
    expect(screen.getByText('const x = 1;')).toBeInTheDocument();
  });

  it('handles CopyButton, ApiKeyField, BatchActionBar', async () => {
    const onClear = vi.fn();
    const onReveal = vi.fn();
    const user = userEvent.setup();

    renderWithApp(
      <div>
        <CopyButton value="hello" label="复制" />
        <ApiKeyField value={null} onReveal={onReveal} />
        <ApiKeyField value="sk-1234567890abcdef" />
        <BatchActionBar selectedCount={2} onClear={onClear} unit="个用户">
          <button type="button">批量删除</button>
        </BatchActionBar>
        <BatchActionBar selectedCount={3} onClear={onClear}>
          <button type="button">批量结束</button>
        </BatchActionBar>
      </div>
    );

    // 传了 unit：按页面显示名词（AC-storage-13、AC-users-59）
    expect(screen.getAllByTestId('batch-action-bar')[0]).toHaveTextContent('已选 2 个用户');
    // 不传：维持「已选 N 项」
    expect(screen.getAllByTestId('batch-action-bar')[1]).toHaveTextContent('已选 3 项');
    await user.click(screen.getAllByText('取消选择')[0]);
    expect(onClear).toHaveBeenCalledTimes(1);

    await user.click(screen.getAllByLabelText('显示 API Key')[0]);
    expect(onReveal).toHaveBeenCalledTimes(1);
  });

  it('StatCard 根元素带 h-full：并排的卡片（有的带说明行、有的不带）等高', () => {
    renderWithApp(<StatCard label="总占用" value="1.2 GB" testId="stat-equal-height" />);

    expect(screen.getByTestId('stat-equal-height')).toHaveClass('h-full');
  });

  it('CopyButton 接受 className，并把 data-* 透传到按钮上（原有样式不丢）', () => {
    renderWithApp(<CopyButton value="sk-123" label="复制" className="ml-2" data-track="copy-key" data-kind="key" />);

    const button = screen.getByRole('button', { name: '复制' });
    expect(button).toHaveClass('ml-2');
    expect(button).toHaveClass('h-7');
    expect(button).toHaveAttribute('data-track', 'copy-key');
    expect(button).toHaveAttribute('data-kind', 'key');
  });

  it('CodeBlock 能给里面的复制按钮挂 testId', () => {
    renderWithApp(<CodeBlock code="const x = 1;" language="ts" copyTestId="code-copy" />);

    expect(screen.getByTestId('code-copy')).toHaveAccessibleName('复制');
  });

  it('CodeBlock 里能横向滚动的 <pre> 可以被键盘聚焦（axe 的 scrollable-region-focusable）', () => {
    renderWithApp(<CodeBlock code="const x = 1;" language="ts" />);

    const pre = screen.getByText('const x = 1;').closest('pre');
    expect(pre).not.toBeNull();
    expect(pre).toHaveAttribute('tabindex', '0');
    expect(pre).toHaveClass('overflow-x-auto');
  });

  it('renders BatchResultDialog and DetailDrawer', () => {
    renderWithApp(
      <div>
        <BatchResultDialog
          open
          onOpenChange={vi.fn()}
          title="批量结果"
          succeededCount={1}
          failedCount={1}
          failures={[{ id: 1, label: 'alice', error: '权限不足' }]}
        />
        <DetailDrawer open onClose={vi.fn()} title="详情抽屉">
          <div>抽屉内容</div>
        </DetailDrawer>
      </div>
    );

    expect(screen.getByTestId('batch-result-dialog')).toHaveTextContent('权限不足');
    expect(screen.getByText('抽屉内容')).toBeInTheDocument();
  });

  it('handles FilterBar, DataTable, DataTablePagination', async () => {
    const onPageChange = vi.fn();
    const onSortChange = vi.fn();
    const onRowClick = vi.fn();
    const user = userEvent.setup();

    renderWithApp(
      <div>
        <FilterBar onReset={vi.fn()}>
          <SearchInput value="" onChange={vi.fn()} />
          <SelectFilter
            label="角色"
            value={undefined}
            onChange={vi.fn()}
            options={[
              { value: undefined, label: '全部' },
              { value: 'admin', label: '管理员', count: 2 },
            ]}
          />
          <DateRangeSelect value="all" onChange={vi.fn()} />
        </FilterBar>
        <DataTable
          columns={[{ id: 'name', header: '名称', accessorKey: 'name' }]}
          data={[{ id: '1', name: 'Alice' }]}
          getRowId={(r) => r.id}
          isPending={false}
          error={null}
          emptyTitle="空"
          sort={null}
          onSortChange={onSortChange}
          selectedIds={[]}
          onSelectedIdsChange={vi.fn()}
          onRowClick={onRowClick}
          isRefetching
          testId="demo-table"
        />
        <DataTablePagination
          page={2}
          pageSize={20}
          total={100}
          totalPages={5}
          onPageChange={onPageChange}
          onPageSizeChange={vi.fn()}
        />
      </div>
    );

    await user.click(screen.getByText('Alice'));
    expect(onRowClick).toHaveBeenCalledWith({ id: '1', name: 'Alice' });

    await user.click(screen.getByTestId('pagination-next'));
    expect(onPageChange).toHaveBeenCalledWith(3);

    const jump = screen.getByTestId('pagination-jump');
    await user.type(jump, '4{Enter}');
    expect(onPageChange).toHaveBeenCalledWith(4);
  });

  it('handles QuickCreateUserDialog submit and result state', async () => {
    const onSubmit = vi.fn().mockResolvedValue({ id: 42, api_key: 'sk-created-key' });
    const onCreated = vi.fn();
    const user = userEvent.setup();

    renderWithApp(<QuickCreateUserDialog open onOpenChange={vi.fn()} onSubmit={onSubmit} onCreated={onCreated} />);

    await user.type(screen.getByTestId('quick-create-username'), 'newuser');
    await user.click(screen.getByTestId('quick-create-submit'));

    await waitFor(() => expect(screen.getByTestId('quick-create-result')).toBeInTheDocument());
    expect(screen.getByTestId('quick-create-result-key')).toHaveTextContent('sk-created-key');

    await user.click(screen.getByTestId('quick-create-result-view-user'));
    expect(onCreated).toHaveBeenCalledWith({ id: 42, api_key: 'sk-created-key' });
  });

  it('covers CopyButton click, DataTable states, Pagination window, SearchInput, RouteProgress', async () => {
    const onSortChange = vi.fn();
    const onPageChange = vi.fn();
    const onSearchChange = vi.fn();
    const user = userEvent.setup();
    const writeText = vi.spyOn(navigator.clipboard, 'writeText').mockResolvedValue(undefined);

    renderWithApp(
      <div>
        <CopyButton value="copied-val" label="点我复制" />
        <SearchInput value="abc" onChange={onSearchChange} />
        <RouteProgress navigating />
        <DataTable
          columns={[{ id: 'name', header: '名称', accessorKey: 'name' }]}
          data={[]}
          getRowId={(r: { id: string; name: string }) => r.id}
          isPending={false}
          error={null}
          emptyTitle="空列表"
          sort={{ field: 'name', order: 'asc' }}
          onSortChange={onSortChange}
          selectedIds={[]}
          onSelectedIdsChange={vi.fn()}
        />
        <DataTable
          columns={[{ id: 'name', header: '名称', accessorKey: 'name' }]}
          data={[]}
          getRowId={(r: { id: string; name: string }) => r.id}
          isPending={false}
          error={new Error('加载失败了')}
          onRetry={vi.fn()}
          emptyTitle="空"
          sort={null}
          onSortChange={onSortChange}
          selectedIds={[]}
          onSelectedIdsChange={vi.fn()}
        />
        <DataTable
          columns={[{ id: 'name', header: '名称', accessorKey: 'name' }]}
          data={[{ id: '1', name: 'Bob' }]}
          getRowId={(r) => r.id}
          isPending={false}
          error={null}
          emptyTitle="空"
          sort={{ field: 'name', order: 'desc' }}
          onSortChange={onSortChange}
          selectedIds={['1']}
          onSelectedIdsChange={vi.fn()}
          mobileCard={(r) => <span>CARD:{r.name}</span>}
          isRefetching
        />
        <DataTablePagination
          page={5}
          pageSize={20}
          total={200}
          totalPages={10}
          onPageChange={onPageChange}
          onPageSizeChange={vi.fn()}
        />
      </div>
    );

    await user.click(screen.getByText('点我复制'));
    expect(writeText).toHaveBeenCalledWith('copied-val');

    await user.click(screen.getByLabelText('清空搜索'));
    expect(onSearchChange).toHaveBeenCalledWith('');

    expect(screen.getByText('空列表')).toBeInTheDocument();
    expect(screen.getByText('加载失败了')).toBeInTheDocument();
    expect(screen.getByText('CARD:Bob')).toBeInTheDocument();

    await user.click(screen.getByText('名称'));
    expect(onSortChange).toHaveBeenCalled();

    await user.click(screen.getByTestId('pagination-first'));
    expect(onPageChange).toHaveBeenCalledWith(1);
    await user.click(screen.getByTestId('pagination-prev'));
    expect(onPageChange).toHaveBeenCalledWith(4);
    await user.click(screen.getByTestId('pagination-last'));
    expect(onPageChange).toHaveBeenCalledWith(10);
  });

  it('covers QuickCreateUserDialog password toggle, regenerate, cancel, and validation', async () => {
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderWithApp(<QuickCreateUserDialog open onOpenChange={onOpenChange} onSubmit={vi.fn()} />);

    const pwd = screen.getByTestId('quick-create-password');
    expect(pwd).toHaveAttribute('type', 'password');
    await user.click(screen.getByTestId('quick-create-password-toggle'));
    expect(pwd).toHaveAttribute('type', 'text');

    await user.click(screen.getByTestId('quick-create-regenerate'));
    await user.click(screen.getByTestId('quick-create-submit'));
    expect(screen.getByRole('alert')).toHaveTextContent('请输入用户名');

    await user.click(screen.getByTestId('quick-create-cancel'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
