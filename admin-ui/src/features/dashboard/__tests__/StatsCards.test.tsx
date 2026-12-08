import { act, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StatsCards } from '../components/StatsCards';
import type { DashboardStats } from '../types';

const SAMPLE_STATS: DashboardStats = {
  activeSessions: 4,
  totalSessions: 14,
  onlineMachines: 3,
  totalMachines: 4,
  totalUsers: 128,
  activeUsers: 50,
  newUsers: 6,
  usedCredits: 18840,
  totalCredits: 120000,
};

describe('StatsCards', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('渲染四张统计卡数值、千分位与说明行（含在线率与积分进度条）', () => {
    render(<StatsCards data={SAMPLE_STATS} isPending={false} error={null} onRetry={vi.fn()} />);

    const sessionsCard = screen.getByTestId('stat-active-sessions');
    expect(sessionsCard).toHaveTextContent('活跃会话');
    expect(sessionsCard).toHaveTextContent('4');
    expect(sessionsCard).toHaveTextContent('共 14 个会话');

    const machinesCard = screen.getByTestId('stat-online-machines');
    expect(machinesCard).toHaveTextContent('在线机器');
    expect(machinesCard).toHaveTextContent('3');
    expect(machinesCard).toHaveTextContent('共 4 台 · 在线率 75%');

    const usersCard = screen.getByTestId('stat-total-users');
    expect(usersCard).toHaveTextContent('总用户');
    expect(usersCard).toHaveTextContent('128');
    expect(usersCard).toHaveTextContent('近 7 天新增 6 人');

    const creditsCard = screen.getByTestId('stat-used-credits');
    expect(creditsCard).toHaveTextContent('已用积分');
    expect(creditsCard).toHaveTextContent('18,840');
    expect(creditsCard).toHaveTextContent('总积分 120,000');
    expect(creditsCard).toHaveTextContent('16%');
    expect(creditsCard.querySelector('[data-slot="progress"]')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: '积分使用率' })).toBeInTheDocument();
  });

  it('在线机器比例按四舍五入显示（3 / 5 → 60%，2 / 4 → 50%）', () => {
    const { rerender } = render(
      <StatsCards
        data={{ ...SAMPLE_STATS, onlineMachines: 3, totalMachines: 5 }}
        isPending={false}
        error={null}
        onRetry={vi.fn()}
      />
    );
    expect(screen.getByTestId('stat-online-machines')).toHaveTextContent('共 5 台 · 在线率 60%');

    rerender(
      <StatsCards
        data={{ ...SAMPLE_STATS, onlineMachines: 2, totalMachines: 4 }}
        isPending={false}
        error={null}
        onRetry={vi.fn()}
      />
    );
    expect(screen.getByTestId('stat-online-machines')).toHaveTextContent('共 4 台 · 在线率 50%');
  });

  it('0 值保护：totalMachines=0 显示尚未接入机器，totalCredits=0 无进度条且无 NaN/Infinity', () => {
    const { container } = render(
      <StatsCards
        data={{
          activeSessions: 0,
          totalSessions: 0,
          onlineMachines: 0,
          totalMachines: 0,
          totalUsers: 0,
          activeUsers: 0,
          newUsers: 0,
          usedCredits: 0,
          totalCredits: 0,
        }}
        isPending={false}
        error={null}
        onRetry={vi.fn()}
      />
    );

    const machinesCard = screen.getByTestId('stat-online-machines');
    expect(machinesCard).toHaveTextContent('尚未接入机器');
    expect(machinesCard).not.toHaveTextContent('在线率');

    const creditsCard = screen.getByTestId('stat-used-credits');
    expect(creditsCard.querySelector('[data-slot="progress"]')).not.toBeInTheDocument();
    expect(creditsCard).not.toHaveTextContent('%');

    expect(container.textContent).not.toMatch(/NaN|undefined|null|Infinity/);
  });

  it('加载骨架延迟 300ms 才出现', () => {
    vi.useFakeTimers();
    render(<StatsCards data={undefined} isPending error={null} onRetry={vi.fn()} />);

    expect(screen.queryByTestId('dashboard-stats-skeleton')).not.toBeInTheDocument();

    act(() => {
      vi.advanceTimersByTime(350);
    });
    expect(screen.getByTestId('dashboard-stats-skeleton')).toBeInTheDocument();
  });

  it('失败时展示错误态，点击重试触发回调', async () => {
    const user = userEvent.setup();
    const onRetry = vi.fn();
    render(<StatsCards data={undefined} isPending={false} error={new Error('服务器错误')} onRetry={onRetry} />);

    const errorEl = screen.getByTestId('dashboard-stats-error');
    expect(errorEl).toHaveTextContent('统计数据加载失败');
    await user.click(screen.getByTestId('dashboard-stats-retry'));
    expect(onRetry).toHaveBeenCalledTimes(1);
  });
});
