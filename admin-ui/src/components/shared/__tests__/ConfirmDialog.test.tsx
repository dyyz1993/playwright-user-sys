import { fireEvent, screen, waitFor } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { renderWithApp } from '@/test/render';
import { ConfirmDialog, type ConfirmDialogProps } from '../ConfirmDialog';

type HarnessProps = Partial<ConfirmDialogProps> & {
  onOpenChangeSpy?: (open: boolean) => void;
  /** false = 不渲染「备注」输入框（用来模拟它中途被拆掉） */
  showOtherInput?: boolean;
};

/** 带一个触发按钮的确认框：点按钮打开；确认、取消、Esc 都由它自己关（和页面里的用法一致） */
function Harness({ onConfirm, onOpenChangeSpy, showOtherInput = true, ...props }: HarnessProps) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" data-testid="trigger" onClick={() => setOpen(true)}>
        删除
      </button>
      {showOtherInput ? <input data-testid="other-input" aria-label="备注" /> : null}
      <button type="button" data-testid="other-button">
        别处
      </button>
      <ConfirmDialog
        open={open}
        onOpenChange={(next) => {
          onOpenChangeSpy?.(next);
          setOpen(next);
        }}
        title="删除这条记录？"
        onConfirm={onConfirm ?? (() => setOpen(false))}
        {...props}
      />
    </>
  );
}

/**
 * 让退出动画在 jsdom 里「看得见」。Radix 的 Presence 靠计算样式里的 animation-name 判断有没有动画，
 * jsdom 没有 CSS，默认是关闭后立刻卸载；这里给确认框内容报一个随 data-state 变化的动画名，
 * 关闭后它会留在页面上，直到收到 animationend 才卸载（和真浏览器里 200ms 退出动画的表现一致）。
 */
function stubExitAnimation() {
  const real = window.getComputedStyle;
  return vi.spyOn(window, 'getComputedStyle').mockImplementation((element) => {
    const style = real(element);
    if (element.getAttribute('data-slot') === 'alert-dialog-content') {
      Object.defineProperty(style, 'animationName', {
        configurable: true,
        get: () => (element.getAttribute('data-state') === 'closed' ? 'exit' : 'enter'),
      });
    }
    return style;
  });
}

describe('ConfirmDialog', () => {
  it('focuses cancel button when destructive is true', async () => {
    renderWithApp(
      <ConfirmDialog
        open
        onOpenChange={vi.fn()}
        title="删除用户？"
        description="删除后不可恢复"
        destructive
        onConfirm={vi.fn()}
      />
    );
    await waitFor(() => {
      expect(screen.getByTestId('confirm-dialog-cancel')).toHaveFocus();
    });
  });

  it('focuses confirm button when destructive is false', async () => {
    const onConfirm = vi.fn();
    const user = userEvent.setup();
    renderWithApp(<ConfirmDialog open onOpenChange={vi.fn()} title="确认执行？" onConfirm={onConfirm} />);
    await waitFor(() => {
      expect(screen.getByTestId('confirm-dialog-confirm')).toHaveFocus();
    });
    await user.click(screen.getByTestId('confirm-dialog-confirm'));
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it('普通确认框：Esc 关闭后焦点回到打开它的按钮', async () => {
    const user = userEvent.setup();
    renderWithApp(<Harness />);

    await user.click(screen.getByTestId('trigger'));
    await waitFor(() => expect(screen.getByTestId('confirm-dialog-confirm')).toHaveFocus());

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('trigger')).toHaveFocus());
  });

  it('危险操作：取消、Esc、确认三条关闭路径都把焦点还给打开它的按钮', async () => {
    const user = userEvent.setup();
    renderWithApp(<Harness destructive />);
    const trigger = screen.getByTestId('trigger');
    const cancel = () => screen.getByTestId('confirm-dialog-cancel');
    const confirm = () => screen.getByTestId('confirm-dialog-confirm');

    // 点「取消」
    await user.click(trigger);
    await waitFor(() => expect(cancel()).toHaveFocus());
    await user.click(cancel());
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());

    // Esc
    await user.keyboard('{Enter}');
    await waitFor(() => expect(cancel()).toHaveFocus());
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());

    // 确认
    await user.keyboard('{Enter}');
    await waitFor(() => expect(cancel()).toHaveFocus());
    await user.click(confirm());
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });

  it('退出动画期间不抢焦点：动画结束、确认框卸载之后才回焦', async () => {
    const getReturnFocus = vi.fn(() => screen.getByTestId('trigger'));
    const user = userEvent.setup();
    const styleSpy = stubExitAnimation();
    try {
      renderWithApp(<Harness getReturnFocus={getReturnFocus} />);
      await user.click(screen.getByTestId('trigger'));
      await waitFor(() => expect(screen.getByTestId('confirm-dialog-confirm')).toHaveFocus());

      await user.keyboard('{Escape}');
      await waitFor(() => expect(screen.getByTestId('confirm-dialog')).toHaveAttribute('data-state', 'closed'));
      // 动画还没放完：确认框还在页面上，这一段里不能动焦点，也不能提前去取回焦的元素
      expect(screen.getByTestId('trigger')).not.toHaveFocus();
      expect(getReturnFocus).not.toHaveBeenCalled();

      fireEvent(
        screen.getByTestId('confirm-dialog'),
        Object.assign(new Event('animationend'), { animationName: 'exit' })
      );
      await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).not.toBeInTheDocument());
      await waitFor(() => expect(screen.getByTestId('trigger')).toHaveFocus());
      expect(getReturnFocus).toHaveBeenCalledTimes(1);
    } finally {
      // 桩挂在全局的 getComputedStyle 上：这条用例失败时也要还原，否则会连累后面的用例
      styleSpy.mockRestore();
    }
  });

  it('getReturnFocus：打开前焦点在别的控件上时（点按钮不聚焦的浏览器），关闭后回到它指定的元素', async () => {
    const getReturnFocus = vi.fn(() => screen.getByTestId('other-button'));
    const user = userEvent.setup();
    renderWithApp(<Harness getReturnFocus={getReturnFocus} />);

    // 先把焦点放在别处，再用不改变焦点的方式打开
    screen.getByTestId('other-input').focus();
    fireEvent.click(screen.getByTestId('trigger'));
    await waitFor(() => expect(screen.getByTestId('confirm-dialog-confirm')).toHaveFocus());
    expect(getReturnFocus).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('confirm-dialog-cancel'));
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('other-button')).toHaveFocus());
    expect(screen.getByTestId('other-input')).not.toHaveFocus();
    expect(getReturnFocus).toHaveBeenCalledTimes(1);
  });

  it('getReturnFocus 取到的元素已经不在页面上时不报错：焦点退回打开前有焦点的元素', async () => {
    const detached = document.createElement('button');
    document.body.append(detached);
    const getReturnFocus = vi.fn(() => {
      // 关闭那一刻触发按钮已经卸载了
      detached.remove();
      return detached;
    });
    const user = userEvent.setup();
    renderWithApp(<Harness getReturnFocus={getReturnFocus} />);

    const input = screen.getByTestId('other-input');
    input.focus();
    fireEvent.click(screen.getByTestId('trigger'));
    await waitFor(() => expect(screen.getByTestId('confirm-dialog-confirm')).toHaveFocus());

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(getReturnFocus).toHaveBeenCalledTimes(1));
    expect(document.activeElement).toBe(input);
    expect(document.activeElement).not.toBe(detached);
  });

  it('回焦目标都不在页面上了就什么都不做：不抛错，也不把焦点交给已卸载的元素', async () => {
    const detached = document.createElement('button');
    const getReturnFocus = vi.fn(() => detached);
    const user = userEvent.setup();
    const ui = (hideInput: boolean) => <Harness getReturnFocus={getReturnFocus} showOtherInput={!hideInput} />;
    const { rerender } = renderWithApp(ui(false));

    screen.getByTestId('other-input').focus();
    fireEvent.click(screen.getByTestId('trigger'));
    await waitFor(() => expect(screen.getByTestId('confirm-dialog-confirm')).toHaveFocus());
    // 对话框开着的时候，原来有焦点的输入框被拆掉了
    rerender(ui(true));
    expect(screen.queryByTestId('other-input')).not.toBeInTheDocument();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(getReturnFocus).toHaveBeenCalledTimes(1));
    expect(document.activeElement).toBe(document.body);
  });

  it('confirmDisabled：只禁用确认按钮——不转圈，取消可用，Esc 照常能关', async () => {
    const onConfirm = vi.fn();
    const onOpenChange = vi.fn();
    const user = userEvent.setup();
    renderWithApp(
      <Harness confirmDisabled confirmText="开始清理" onConfirm={onConfirm} onOpenChangeSpy={onOpenChange} />
    );

    await user.click(screen.getByTestId('trigger'));
    await waitFor(() => expect(screen.getByTestId('confirm-dialog')).toBeInTheDocument());
    const confirm = screen.getByTestId('confirm-dialog-confirm');
    expect(confirm).toBeDisabled();
    expect(confirm).toHaveTextContent('开始清理');
    expect(confirm.querySelector('svg')).toBeNull();
    expect(screen.getByTestId('confirm-dialog-cancel')).toBeEnabled();

    await user.click(confirm);
    expect(onConfirm).not.toHaveBeenCalled();

    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).not.toBeInTheDocument());
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it('普通确认框的确认按钮不可用时，打开后焦点落「取消」（禁用的按钮聚焦不了，焦点不能留在遮罩后面）', async () => {
    const user = userEvent.setup();
    renderWithApp(<Harness confirmDisabled />);

    await user.click(screen.getByTestId('trigger'));

    await waitFor(() => expect(screen.getByTestId('confirm-dialog-cancel')).toHaveFocus());
  });

  it('loading：确认按钮转圈并禁用，取消、Esc 都关不掉；两个按钮都禁用时焦点落到对话框本身', async () => {
    const user = userEvent.setup();
    renderWithApp(<Harness loading />);

    await user.click(screen.getByTestId('trigger'));
    // 两个按钮都是禁用的：焦点落到对话框本身，不留在遮罩后面
    const dialog = screen.getByTestId('confirm-dialog');
    await waitFor(() => expect(document.activeElement).toBe(dialog));
    expect(screen.getByTestId('confirm-dialog-confirm')).toBeDisabled();
    expect(screen.getByTestId('confirm-dialog-confirm').querySelector('svg')).not.toBeNull();
    expect(screen.getByTestId('confirm-dialog-cancel')).toBeDisabled();

    await user.click(screen.getByTestId('confirm-dialog-cancel'));
    await user.keyboard('{Escape}');
    expect(dialog).toBeInTheDocument();
  });

  it('点遮罩：非提交中在遮罩上按下指针就关闭，焦点回到打开它的按钮（06 §11.6 / AC-storage-22）', async () => {
    const user = userEvent.setup();
    renderWithApp(<Harness />);

    await user.click(screen.getByTestId('trigger'));
    await waitFor(() => expect(screen.getByTestId('confirm-dialog-confirm')).toHaveFocus());

    const overlay = document.querySelector('[data-slot="alert-dialog-overlay"]');
    expect(overlay).not.toBeNull();
    fireEvent.pointerDown(overlay as Element);
    await waitFor(() => expect(screen.queryByTestId('confirm-dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByTestId('trigger')).toHaveFocus());
  });

  it('提交中在遮罩上按下指针不关闭', async () => {
    const user = userEvent.setup();
    renderWithApp(<Harness loading />);

    await user.click(screen.getByTestId('trigger'));
    const dialog = screen.getByTestId('confirm-dialog');
    await waitFor(() => expect(document.activeElement).toBe(dialog));

    const overlay = document.querySelector('[data-slot="alert-dialog-overlay"]');
    expect(overlay).not.toBeNull();
    fireEvent.pointerDown(overlay as Element);
    expect(screen.getByTestId('confirm-dialog')).toBeInTheDocument();
  });
});
