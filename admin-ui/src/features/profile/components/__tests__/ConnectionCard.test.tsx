import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { ConnectionCard } from '../ConnectionCard';

describe('ConnectionCard 可访问性（axe scrollable-region-focusable）', () => {
  it('快速开始的可滚动代码块 pre 可以被键盘聚焦（tabindex=0）', () => {
    render(
      <ConnectionCard
        managerUrl="http://127.0.0.1:3000"
        grpcPort={50152}
        proxyPort={3001}
        isPending={false}
        isError={false}
        onRetry={vi.fn()}
      />
    );

    const pre = screen.getByTestId('profile-quick-start-node').querySelector('pre');
    expect(pre).not.toBeNull();
    expect(pre).toHaveAttribute('tabindex', '0');
  });
});
