import { screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { SortState } from '@/components/shared/DataTable';
import { renderWithApp } from '@/test/render';
import type { StorageUserItem } from '../../types';
import { StorageTable } from '../StorageTable';

const ITEM = {
  userId: 7,
  username: 'alice',
  sessionsSize: 1024,
  sharedSize: 512,
  totalSize: 1536,
  sessionsCount: 3,
  machines: [],
  isOverLimit: false,
} as StorageUserItem;

function renderTable(items: StorageUserItem[] = [ITEM]) {
  return renderWithApp(
    <StorageTable
      items={items}
      total={items.length}
      page={1}
      pageSize={20}
      totalPages={1}
      sort={{ field: 'username', order: 'desc' } as SortState}
      selectedIds={[]}
      isPending={false}
      isRefetching={false}
      error={null}
      hasSearch={false}
      onSortChange={vi.fn()}
      onSelectedIdsChange={vi.fn()}
      onPageChange={vi.fn()}
      onPageSizeChange={vi.fn()}
      onRetry={vi.fn()}
      onResetFilters={vi.fn()}
      onCleanupRow={vi.fn()}
    />
  );
}

describe('StorageTable 可访问性（axe link-name）', () => {
  it('头像链接（只有 aria-hidden 头像）有可读名称，与同页对该用户的叫法一致', () => {
    renderTable();

    const links = screen.getAllByRole('link', { name: 'alice' });
    // 用户名文字链接 + 头像链接都叫 alice
    expect(links.length).toBe(2);
    for (const link of links) {
      expect(link).toHaveAttribute('href', '/users?user=7');
    }
  });

  it('头像链接不参与 Tab 序（旁边有用户名文字链接）', () => {
    const { container } = renderTable();
    const avatarLinks = Array.from(container.querySelectorAll('a[tabindex="-1"]'));
    expect(avatarLinks.length).toBeGreaterThan(0);
    for (const link of avatarLinks) {
      expect(link).toHaveAccessibleName('alice');
    }
  });
});
