import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { MemoryRouter } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import ProfilePage from '../components/ProfilePage';

const mockUseCurrentUser = vi.fn();
const mockUseRuntimeConfig = vi.fn();
const mockUseMyStats = vi.fn();
const mockUseMyCreditHistory = vi.fn();
const mockUseUpdateProfile = vi.fn();
const mockUseChangePassword = vi.fn();
const mockUseRevealMyApiKey = vi.fn();
const mockUseRegenerateApiKey = vi.fn();
const mockUseTestConnection = vi.fn();

vi.mock('@/api/queries', () => ({
  useCurrentUser: () => mockUseCurrentUser(),
  useRuntimeConfig: () => mockUseRuntimeConfig(),
}));

vi.mock('../api', () => ({
  useMyStats: () => mockUseMyStats(),
  useMyCreditHistory: () => mockUseMyCreditHistory(),
  useUpdateProfile: () => mockUseUpdateProfile(),
  useChangePassword: () => mockUseChangePassword(),
  useRevealMyApiKey: () => mockUseRevealMyApiKey(),
  useRegenerateApiKey: () => mockUseRegenerateApiKey(),
  useTestConnection: () => mockUseTestConnection(),
}));

vi.mock('sonner', () => ({
  toast: {
    success: vi.fn(),
    error: vi.fn(),
  },
}));

function renderPage() {
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={queryClient}>
      <TooltipProvider>
        <MemoryRouter initialEntries={['/profile']}>
          <ProfilePage />
        </MemoryRouter>
      </TooltipProvider>
    </QueryClientProvider>
  );
}

const adminUser = {
  id: 12,
  username: 'zhang_san',
  email: 'zhang@example.com',
  role: 'admin',
  credits: 1200,
  webhook_url: 'https://example.com/webhook',
  created_at: '2026-12-01T10:00:00.000Z',
};

const defaultConfig = {
  managerUrl: 'api.example.com:3000',
  grpcPort: 50051,
  proxyPort: 8081,
  demo: { enabled: false, idleTimeoutSeconds: 300 },
  limits: { maxUploadBytes: 104857600, maxRechargeAmount: 1000000, maxBatchUsers: 100, maxSessionBatch: 500 },
};

const sampleCredits = Array.from({ length: 8 }, (_, idx) => ({
  id: idx + 1,
  user_id: 12,
  action: idx === 0 ? 'recharge' : idx === 1 ? 'use' : idx === 2 ? 'refund' : 'use',
  amount: (idx + 1) * 10,
  balance_after: 1000 + idx * 10,
  description: idx === 1 ? null : `记录 ${idx + 1}`,
  created_at: '2026-12-07T10:00:00.000Z',
}));

beforeEach(() => {
  vi.clearAllMocks();
  mockUseCurrentUser.mockReturnValue({ data: adminUser, isPending: false, isError: false, refetch: vi.fn() });
  mockUseRuntimeConfig.mockReturnValue({ data: defaultConfig, isPending: false, isError: false, refetch: vi.fn() });
  mockUseMyStats.mockReturnValue({
    data: { total_sessions: 34, total_duration: 7500, total_credits_used: 300 },
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  });
  mockUseMyCreditHistory.mockReturnValue({
    data: sampleCredits,
    isPending: false,
    isError: false,
    refetch: vi.fn(),
  });
  mockUseUpdateProfile.mockReturnValue({ mutateAsync: vi.fn().mockResolvedValue(null), isPending: false });
  mockUseChangePassword.mockReturnValue({ mutateAsync: vi.fn().mockResolvedValue(null), isPending: false });
  mockUseRevealMyApiKey.mockReturnValue({
    mutateAsync: vi.fn().mockResolvedValue('sk-test-1234567890'),
    isPending: false,
  });
  mockUseRegenerateApiKey.mockReturnValue({
    mutateAsync: vi.fn().mockResolvedValue('sk-new-1234567890'),
    isPending: false,
  });
  mockUseTestConnection.mockReturnValue({ mutateAsync: vi.fn().mockResolvedValue(null), isPending: false });
});

describe('ProfilePage', () => {
  it('shows view-all-credits link for admin and hides it for regular user', () => {
    const { unmount } = renderPage();
    expect(screen.getByTestId('profile-credits-all')).toHaveTextContent('查看全部积分明细');
    unmount();

    mockUseCurrentUser.mockReturnValue({
      data: { ...adminUser, role: 'user' },
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    });
    renderPage();
    expect(screen.queryByTestId('profile-credits-all')).not.toBeInTheDocument();
  });

  it('renders at most 5 credit history rows with correct signs, labels and fallback dash', () => {
    renderPage();
    const table = screen.getByTestId('profile-credits-history');
    const bodyRows = table.querySelectorAll('tbody tr');
    expect(bodyRows.length).toBe(5);
    expect(table).toHaveTextContent('+10');
    expect(table).toHaveTextContent('-20');
    expect(table).toHaveTextContent('+30');
    expect(table).toHaveTextContent('充值');
    expect(table).toHaveTextContent('消耗');
    expect(table).toHaveTextContent('退还');
    expect(table).toHaveTextContent('—');
  });

  it('shows empty state and error state copy for credit history', () => {
    mockUseMyCreditHistory.mockReturnValue({ data: [], isPending: false, isError: false, refetch: vi.fn() });
    const { unmount } = renderPage();
    expect(screen.getByTestId('profile-credits-history-empty')).toHaveTextContent('暂无积分流水');
    unmount();

    mockUseMyCreditHistory.mockReturnValue({ data: undefined, isPending: false, isError: true, refetch: vi.fn() });
    renderPage();
    expect(screen.getByTestId('profile-credits-history-error')).toHaveTextContent('积分流水加载失败');
  });

  it('submits both email and webhook_url including empty strings when clearing', async () => {
    const user = userEvent.setup();
    const mutateAsync = vi.fn().mockResolvedValue(null);
    mockUseUpdateProfile.mockReturnValue({ mutateAsync, isPending: false });

    renderPage();
    const emailInput = screen.getByTestId('profile-email');
    const webhookInput = screen.getByTestId('profile-webhook');
    const saveButton = screen.getByTestId('profile-save');

    expect(saveButton).toBeDisabled();

    await user.clear(emailInput);
    await user.clear(webhookInput);
    expect(saveButton).toBeEnabled();

    await user.click(saveButton);
    await waitFor(() => {
      expect(mutateAsync).toHaveBeenCalledWith({ email: '', webhook_url: '' });
    });
  });

  it('renders progress bar with percentage and omits it without NaN when denominator is 0', () => {
    const { unmount } = renderPage();
    expect(screen.getByText('已用 20%')).toBeInTheDocument();
    expect(screen.getByRole('progressbar', { name: '积分使用率' })).toBeInTheDocument();
    unmount();

    mockUseCurrentUser.mockReturnValue({
      data: { ...adminUser, credits: 0 },
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    });
    mockUseMyStats.mockReturnValue({
      data: { total_sessions: 0, total_duration: 0, total_credits_used: 0 },
      isPending: false,
      isError: false,
      refetch: vi.fn(),
    });
    renderPage();
    expect(screen.queryByText(/NaN/)).not.toBeInTheDocument();
    expect(screen.queryByText(/已用 \d+%/)).not.toBeInTheDocument();
  });
});
