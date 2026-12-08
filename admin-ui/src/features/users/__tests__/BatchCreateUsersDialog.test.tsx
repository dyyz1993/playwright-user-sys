import { act, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { renderWithApp } from '@/test/render';
import { BatchCreateUsersDialog } from '../components/BatchCreateUsersDialog';
import type { BatchCreateRow, CreateUserBody } from '../types';

const mockBatchCreateMutateAsync = vi.fn();

vi.mock('../api', () => ({
  useBatchCreateUsers: () => ({ mutateAsync: mockBatchCreateMutateAsync, isPending: false }),
}));

describe('BatchCreateUsersDialog', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('默认值、焦点与密码方式切换，按序生成用户名与独立随机密码', async () => {
    const user = userEvent.setup();
    mockBatchCreateMutateAsync.mockImplementation(
      async ({
        bodies,
        onProgress,
      }: {
        bodies: CreateUserBody[];
        onProgress?: (row: BatchCreateRow, index: number) => void;
      }) => {
        const rows: BatchCreateRow[] = bodies.map((b, i) => ({
          username: b.username,
          ok: true,
          password: b.password,
          apiKey: `sk-key-${i + 1}`,
        }));
        rows.forEach((r, i) => onProgress?.(r, i));
        return { rows, rateLimited: false, stopped: false };
      }
    );

    renderWithApp(<BatchCreateUsersDialog open onOpenChange={vi.fn()} />);

    const countInput = screen.getByTestId('users-batch-create-count') as HTMLInputElement;
    expect(countInput.value).toBe('5');
    expect(countInput).toHaveFocus();
    expect(screen.getByTestId('users-batch-create-prefix-hint')).toHaveTextContent('将创建 <前缀>-01、<前缀>-02 …');
    expect(screen.queryByTestId('users-batch-create-password')).not.toBeInTheDocument();

    await user.clear(countInput);
    await user.type(countInput, '3');
    await user.type(screen.getByTestId('users-batch-create-prefix'), 'team');
    expect(screen.getByTestId('users-batch-create-prefix-hint')).toHaveTextContent('将创建 team-01、team-02 …');

    await user.click(screen.getByTestId('users-batch-create-submit'));

    await waitFor(() => expect(mockBatchCreateMutateAsync).toHaveBeenCalledTimes(1));
    const passedBodies = mockBatchCreateMutateAsync.mock.calls[0]?.[0]?.bodies as CreateUserBody[];
    expect(passedBodies.map((b) => b.username)).toEqual(['team-01', 'team-02', 'team-03']);
    expect(new Set(passedBodies.map((b) => b.password)).size).toBe(3);
    passedBodies.forEach((b) => {
      expect(b.email).toBeUndefined();
      expect(b.password).toMatch(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{16}$/);
    });

    const resultBox = await screen.findByTestId('users-batch-create-result');
    expect(resultBox).toHaveAttribute('data-succeeded', '3');
    expect(resultBox).toHaveAttribute('data-failed', '0');
    expect(screen.getAllByTestId('users-batch-create-row')).toHaveLength(3);
  });

  it('统一密码模式共用同一个密码；409 标红继续；全失败禁用复制和下载', async () => {
    const user = userEvent.setup();
    mockBatchCreateMutateAsync.mockImplementation(
      async ({
        bodies,
        onProgress,
      }: {
        bodies: CreateUserBody[];
        onProgress?: (row: BatchCreateRow, index: number) => void;
      }) => {
        const rows: BatchCreateRow[] = bodies.map((b) => ({
          username: b.username,
          ok: false,
          error: '用户名已存在',
        }));
        rows.forEach((r, i) => onProgress?.(r, i));
        return { rows, rateLimited: false, stopped: false };
      }
    );

    renderWithApp(<BatchCreateUsersDialog open onOpenChange={vi.fn()} />);

    const modeGroup = screen.getByTestId('users-batch-create-password-mode');
    await user.click(within(modeGroup).getByText('全部使用同一个密码'));
    const pwdInput = screen.getByTestId('users-batch-create-password') as HTMLInputElement;
    const firstPwd = pwdInput.value;
    expect(firstPwd.length).toBe(16);

    await user.click(screen.getByTestId('users-batch-create-regenerate'));
    expect((screen.getByTestId('users-batch-create-password') as HTMLInputElement).value).not.toBe(firstPwd);

    await user.clear(screen.getByTestId('users-batch-create-count'));
    await user.type(screen.getByTestId('users-batch-create-count'), '2');
    await user.type(screen.getByTestId('users-batch-create-prefix'), 'dup');
    await user.click(screen.getByTestId('users-batch-create-submit'));

    const resultBox = await screen.findByTestId('users-batch-create-result');
    expect(resultBox).toHaveAttribute('data-succeeded', '0');
    expect(resultBox).toHaveAttribute('data-failed', '2');
    expect(screen.getByTestId('users-batch-create-copy-all')).toBeDisabled();
    expect(screen.getByTestId('users-batch-create-download')).toBeDisabled();
  });

  it('429 停止展示未创建数量；有改动关闭先弹 discard-dialog', async () => {
    const user = userEvent.setup();
    const onOpenChange = vi.fn();

    renderWithApp(<BatchCreateUsersDialog open onOpenChange={onOpenChange} />);

    // 有改动关闭弹 discard-dialog
    await user.type(screen.getByTestId('users-batch-create-prefix'), 'abc');
    await user.click(screen.getByTestId('users-batch-create-cancel'));
    const discard = await screen.findByTestId('discard-dialog');
    expect(within(discard).getByTestId('discard-dialog-cancel')).toHaveFocus();
    await user.click(within(discard).getByTestId('discard-dialog-cancel'));

    // 模拟 429 停止
    mockBatchCreateMutateAsync.mockImplementation(
      async ({
        bodies,
        onProgress,
      }: {
        bodies: CreateUserBody[];
        onProgress?: (row: BatchCreateRow, index: number) => void;
      }) => {
        const rows: BatchCreateRow[] = [
          { username: bodies[0]?.username ?? 'abc-01', ok: true, password: 'Password1', apiKey: 'sk-1' },
          { username: bodies[1]?.username ?? 'abc-02', ok: false, error: '操作过于频繁' },
        ];
        rows.forEach((r, i) => onProgress?.(r, i));
        return { rows, rateLimited: true, stopped: true };
      }
    );

    await user.click(screen.getByTestId('users-batch-create-submit'));
    const resultBox = await screen.findByTestId('users-batch-create-result');
    expect(resultBox).toHaveAttribute('data-succeeded', '1');
    expect(resultBox).toHaveAttribute('data-failed', '1');
    expect(resultBox).toHaveAttribute('data-skipped', '3');
    expect(resultBox).toHaveTextContent('已停止：成功 1 个，失败 1 个，未创建 3 个');
  });

  it('单行复制、复制全部成功的与下载 CSV 正确生成内容，创建中可点击停止且不能用 Esc 关闭', async () => {
    const user = userEvent.setup();
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, 'clipboard', {
      value: { writeText },
      configurable: true,
    });
    const createObjectURL = vi.fn().mockReturnValue('blob:mock-csv');
    const revokeObjectURL = vi.fn();
    Object.defineProperty(URL, 'createObjectURL', { value: createObjectURL, configurable: true });
    Object.defineProperty(URL, 'revokeObjectURL', { value: revokeObjectURL, configurable: true });

    const deferred: { finish: (() => void) | null } = { finish: null };
    mockBatchCreateMutateAsync.mockImplementation(
      ({
        bodies,
        signal,
        onProgress,
      }: {
        bodies: CreateUserBody[];
        signal?: AbortSignal;
        onProgress?: (row: BatchCreateRow, index: number) => void;
      }) =>
        new Promise((resolve) => {
          deferred.finish = () => {
            const first: BatchCreateRow = {
              username: bodies[0]?.username ?? 'run-01',
              ok: true,
              password: bodies[0]?.password ?? 'Password1',
              apiKey: 'sk-run-01',
            };
            onProgress?.(first, 0);
            resolve({ rows: [first], rateLimited: false, stopped: Boolean(signal?.aborted) });
          };
        })
    );

    const onOpenChange = vi.fn();
    renderWithApp(<BatchCreateUsersDialog open onOpenChange={onOpenChange} />);

    await user.clear(screen.getByTestId('users-batch-create-count'));
    await user.type(screen.getByTestId('users-batch-create-count'), '3');
    await user.type(screen.getByTestId('users-batch-create-prefix'), 'run');
    await user.click(screen.getByTestId('users-batch-create-submit'));

    expect(await screen.findByTestId('users-batch-create-progress')).toHaveTextContent('正在创建 1 / 3');
    // 创建中按 Esc 不关闭
    await user.keyboard('{Escape}');
    expect(onOpenChange).not.toHaveBeenCalledWith(false);

    const anchorClickSpy = vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(() => {});
    // 点击停止
    await user.click(screen.getByTestId('users-batch-create-stop'));
    await act(async () => {
      deferred.finish?.();
    });

    const resultBox = await screen.findByTestId('users-batch-create-result');
    expect(resultBox).toHaveAttribute('data-succeeded', '1');
    expect(resultBox).toHaveAttribute('data-skipped', '2');

    // 复制单行与全部
    await user.click(screen.getByTestId('users-batch-create-row-copy'));
    expect(writeText).toHaveBeenCalledWith(expect.stringMatching(/^run-01\t.+\tsk-run-01$/));
    await user.click(screen.getByTestId('users-batch-create-copy-all'));
    expect(writeText).toHaveBeenCalledTimes(2);

    // 下载 CSV
    await user.click(screen.getByTestId('users-batch-create-download'));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    expect(anchorClickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith('blob:mock-csv');
    anchorClickSpy.mockRestore();

    // 完成关闭
    await user.click(screen.getByTestId('users-batch-create-close'));
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });
});
