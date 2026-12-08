import { render, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { TooltipProvider } from '@/components/ui/tooltip';
import { ApiKeyCard } from '../components/ApiKeyCard';

const mockUseRevealMyApiKey = vi.fn();
const mockUseRegenerateApiKey = vi.fn();
const mockUseTestConnection = vi.fn();
const mockToastSuccess = vi.fn();
const mockToastError = vi.fn();

vi.mock('../api', () => ({
  useRevealMyApiKey: () => mockUseRevealMyApiKey(),
  useRegenerateApiKey: () => mockUseRegenerateApiKey(),
  useTestConnection: () => mockUseTestConnection(),
}));

vi.mock('sonner', () => ({
  toast: {
    success: (...args: unknown[]) => mockToastSuccess(...args),
    error: (...args: unknown[]) => mockToastError(...args),
  },
}));

function renderCard(props?: { userLoading?: boolean }) {
  return render(
    <TooltipProvider>
      <ApiKeyCard userLoading={props?.userLoading ?? false} />
    </TooltipProvider>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mockUseRevealMyApiKey.mockReturnValue({
    mutateAsync: vi.fn().mockResolvedValue('sk-abcd123456789f2c'),
    isPending: false,
  });
  mockUseRegenerateApiKey.mockReturnValue({
    mutateAsync: vi.fn().mockResolvedValue('sk-new9876543210zz'),
    isPending: false,
  });
  mockUseTestConnection.mockReturnValue({
    mutateAsync: vi.fn().mockResolvedValue(null),
    isPending: false,
  });
});

describe('ApiKeyCard', () => {
  it('shows 16 dots by default without fetching key or showing copy button', () => {
    const revealMutate = vi.fn();
    mockUseRevealMyApiKey.mockReturnValue({ mutateAsync: revealMutate, isPending: false });

    renderCard();
    expect(screen.getByTestId('profile-key')).toHaveTextContent('••••••••••••••••');
    expect(screen.queryByTestId('profile-key-copy')).not.toBeInTheDocument();
    expect(revealMutate).not.toHaveBeenCalled();
  });

  it('fetches key once on reveal, masks on hide, and reveals again without refetching', async () => {
    const user = userEvent.setup();
    const revealMutate = vi.fn().mockResolvedValue('sk-abcd123456789f2c');
    mockUseRevealMyApiKey.mockReturnValue({ mutateAsync: revealMutate, isPending: false });

    renderCard();
    const toggle = screen.getByTestId('profile-key-toggle');

    await user.click(toggle);
    await waitFor(() => {
      expect(screen.getByTestId('profile-key')).toHaveTextContent('sk-abcd123456789f2c');
    });
    expect(revealMutate).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId('profile-key-copy')).toBeInTheDocument();

    await user.click(toggle);
    expect(screen.getByTestId('profile-key')).toHaveTextContent('sk-a…9f2c');

    await user.click(toggle);
    expect(screen.getByTestId('profile-key')).toHaveTextContent('sk-abcd123456789f2c');
    expect(revealMutate).toHaveBeenCalledTimes(1);
  });

  it('copies the full api key even when masked', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });

    renderCard();
    await user.click(screen.getByTestId('profile-key-toggle'));
    await waitFor(() => {
      expect(screen.getByTestId('profile-key')).toHaveTextContent('sk-abcd123456789f2c');
    });
    await user.click(screen.getByTestId('profile-key-toggle'));
    await user.click(screen.getByTestId('profile-key-copy'));

    expect(writeText).toHaveBeenCalledWith('sk-abcd123456789f2c');
    expect(mockToastSuccess).toHaveBeenCalledWith('已复制');
  });

  it('shows error toast when revealing key fails and stays unfetched', async () => {
    const user = userEvent.setup();
    mockUseRevealMyApiKey.mockReturnValue({
      mutateAsync: vi.fn().mockRejectedValue(new Error('')),
      isPending: false,
    });

    renderCard();
    await user.click(screen.getByTestId('profile-key-toggle'));
    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith('读取 API Key 失败');
    });
    expect(screen.getByTestId('profile-key')).toHaveTextContent('••••••••••••••••');
    expect(screen.queryByTestId('profile-key-copy')).not.toBeInTheDocument();
  });

  it('requires confirmation before reset, cancels cleanly, and shows result dialog on success', async () => {
    const user = userEvent.setup();
    const regenMutate = vi.fn().mockResolvedValue('sk-new9876543210zz');
    mockUseRegenerateApiKey.mockReturnValue({ mutateAsync: regenMutate, isPending: false });

    renderCard();
    await user.click(screen.getByTestId('profile-key-reset'));
    expect(screen.getByTestId('profile-key-confirm')).toBeInTheDocument();
    expect(screen.getByTestId('profile-key-confirm-cancel')).toHaveFocus();

    await user.click(screen.getByTestId('profile-key-confirm-cancel'));
    expect(regenMutate).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('profile-key-reset'));
    await user.click(screen.getByTestId('profile-key-confirm-confirm'));
    await waitFor(() => {
      expect(screen.getByTestId('profile-key-result')).toBeInTheDocument();
    });
    expect(screen.getByTestId('profile-key-result-value')).toHaveTextContent('sk-new9876543210zz');

    await user.click(screen.getByRole('button', { name: '关闭' }));
    await waitFor(() => {
      expect(screen.queryByTestId('profile-key-result')).not.toBeInTheDocument();
    });
    expect(screen.getByTestId('profile-key')).toHaveTextContent('sk-n…10zz');
  });

  it('shows 429 rate-limit toast when reset returns 429', async () => {
    const user = userEvent.setup();
    mockUseRegenerateApiKey.mockReturnValue({
      mutateAsync: vi.fn().mockRejectedValue(new ApiError(429, 'Too many requests')),
      isPending: false,
    });

    renderCard();
    await user.click(screen.getByTestId('profile-key-reset'));
    await user.click(screen.getByTestId('profile-key-confirm-confirm'));
    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith('操作过于频繁，请稍后再试');
    });
  });

  it('shows generate button without confirm dialog when api_key is null', async () => {
    const user = userEvent.setup();
    mockUseRevealMyApiKey.mockReturnValue({ mutateAsync: vi.fn().mockResolvedValue(null), isPending: false });
    const regenMutate = vi.fn().mockResolvedValue('sk-gen1234567890aa');
    mockUseRegenerateApiKey.mockReturnValue({ mutateAsync: regenMutate, isPending: false });

    renderCard();
    await user.click(screen.getByTestId('profile-key-toggle'));
    await waitFor(() => {
      expect(screen.getByText('尚未生成 API Key')).toBeInTheDocument();
    });
    expect(screen.getByTestId('profile-key-reset')).toHaveTextContent('生成 API Key');
    expect(screen.getByTestId('profile-test-connection')).toBeDisabled();

    await user.click(screen.getByTestId('profile-key-reset'));
    expect(screen.queryByTestId('profile-key-confirm')).not.toBeInTheDocument();
    await waitFor(() => {
      expect(regenMutate).toHaveBeenCalledTimes(1);
      expect(screen.getByTestId('profile-key-result')).toBeInTheDocument();
    });
  });

  it('tests connection: fetches key once without revealing UI, then calls verify', async () => {
    const user = userEvent.setup();
    const revealMutate = vi.fn().mockResolvedValue('sk-abcd123456789f2c');
    const verifyMutate = vi.fn().mockResolvedValue(null);
    mockUseRevealMyApiKey.mockReturnValue({ mutateAsync: revealMutate, isPending: false });
    mockUseTestConnection.mockReturnValue({ mutateAsync: verifyMutate, isPending: false });

    renderCard();
    await user.click(screen.getByTestId('profile-test-connection'));
    await waitFor(() => {
      expect(verifyMutate).toHaveBeenCalledWith('sk-abcd123456789f2c');
    });
    expect(revealMutate).toHaveBeenCalledTimes(1);
    expect(mockToastSuccess).toHaveBeenCalledWith('连接成功，API Key 有效');
    expect(screen.getByTestId('profile-key')).toHaveTextContent('••••••••••••••••');
    expect(screen.queryByTestId('profile-key-copy')).not.toBeInTheDocument();

    await user.click(screen.getByTestId('profile-test-connection'));
    await waitFor(() => {
      expect(verifyMutate).toHaveBeenCalledTimes(2);
    });
    expect(revealMutate).toHaveBeenCalledTimes(1);
  });

  it('does not call verify when fetching key fails or key is null', async () => {
    const user = userEvent.setup();
    const verifyMutate = vi.fn();
    mockUseRevealMyApiKey.mockReturnValue({
      mutateAsync: vi.fn().mockRejectedValue(new ApiError(500, '读取失败')),
      isPending: false,
    });
    mockUseTestConnection.mockReturnValue({ mutateAsync: verifyMutate, isPending: false });

    const { unmount } = renderCard();
    await user.click(screen.getByTestId('profile-test-connection'));
    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith('读取失败');
    });
    expect(verifyMutate).not.toHaveBeenCalled();
    unmount();

    mockUseRevealMyApiKey.mockReturnValue({ mutateAsync: vi.fn().mockResolvedValue(null), isPending: false });
    renderCard();
    await user.click(screen.getByTestId('profile-test-connection'));
    await waitFor(() => {
      expect(mockToastError).toHaveBeenCalledWith('请先生成 API Key');
    });
    expect(verifyMutate).not.toHaveBeenCalled();
    expect(screen.getByTestId('profile-test-connection')).toBeDisabled();
  });
});
