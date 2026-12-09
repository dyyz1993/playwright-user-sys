import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it, vi } from 'vitest';
import { renderWithApp } from '@/test/render';
import { UserSelect, type UserOption } from '../UserSelect';

const noLookup = () => vi.fn().mockResolvedValue(null);

describe('UserSelect', () => {
  it('searches users, selects enabled option, and disables options with disabledReason', async () => {
    const onChange = vi.fn();
    const onSearch = vi.fn().mockResolvedValue([
      { id: 1, username: 'alice', credits: 1200 },
      { id: 2, username: 'bob', credits: 50, disabledReason: '没有 API Key' },
    ]);
    const onLookup = vi.fn().mockResolvedValue(null);
    const user = userEvent.setup();

    renderWithApp(<UserSelect value={null} onChange={onChange} onSearch={onSearch} onLookup={onLookup} />);

    await user.click(screen.getByRole('combobox'));
    await waitFor(() => expect(screen.getByTestId('user-select-option-1')).toBeInTheDocument());

    const disabledOpt = screen.getByTestId('user-select-option-2');
    expect(disabledOpt).toBeDisabled();
    expect(disabledOpt).toHaveAttribute('aria-disabled', 'true');
    expect(disabledOpt).toHaveTextContent('没有 API Key');

    await user.click(disabledOpt);
    expect(onChange).not.toHaveBeenCalled();

    await user.click(screen.getByTestId('user-select-option-1'));
    expect(onChange).toHaveBeenCalledWith(1);
  });

  it('uses custom testId prefix when provided and looks up initial value', async () => {
    const onLookup = vi.fn().mockResolvedValue({ id: 9, username: 'charlie', credits: 300 });
    renderWithApp(
      <UserSelect
        value={9}
        onChange={vi.fn()}
        testId="credits-user-select"
        onSearch={vi.fn().mockResolvedValue([])}
        onLookup={onLookup}
      />
    );
    expect(screen.getByTestId('credits-user-select')).toBeInTheDocument();
    await waitFor(() => expect(screen.getByText('charlie')).toBeInTheDocument());
  });

  it('exposes non-empty combobox aria-label containing visible text across states', async () => {
    let resolveLookup: ((user: { id: number; username: string; credits: number } | null) => void) | undefined;
    const onLookup = vi.fn().mockImplementation(
      () =>
        new Promise<{ id: number; username: string; credits: number } | null>((resolve) => {
          resolveLookup = resolve;
        })
    );

    const { rerender } = renderWithApp(
      <UserSelect
        value={null}
        onChange={vi.fn()}
        placeholder="请选择目标用户"
        onSearch={vi.fn().mockResolvedValue([])}
        onLookup={onLookup}
      />
    );

    const emptyTrigger = screen.getByRole('combobox');
    expect(emptyTrigger).toHaveAttribute('aria-label', '选择用户：请选择目标用户');
    expect(emptyTrigger.textContent).toContain('请选择目标用户');

    rerender(
      <UserSelect
        value={9}
        onChange={vi.fn()}
        placeholder="请选择目标用户"
        onSearch={vi.fn().mockResolvedValue([])}
        onLookup={onLookup}
      />
    );
    const pendingTrigger = screen.getByRole('combobox');
    expect(pendingTrigger).toHaveAttribute('aria-label', '选择用户：用户 #9');
    expect(pendingTrigger.textContent).toContain('用户 #9');

    resolveLookup?.({ id: 9, username: 'charlie', credits: 300 });
    await waitFor(() => {
      const resolvedTrigger = screen.getByRole('combobox');
      expect(resolvedTrigger).toHaveAttribute('aria-label', '选择用户：charlie');
      expect(resolvedTrigger.textContent).toContain('charlie');
    });
  });

  it('回显：onLookup 返回 null 时显示「用户不存在」，每个 id 只查一次，清除按钮还在', async () => {
    const onLookup = vi.fn().mockResolvedValue(null);
    renderWithApp(<UserSelect value={404} onChange={vi.fn()} onSearch={vi.fn()} onLookup={onLookup} />);

    await waitFor(() => expect(screen.getByRole('combobox')).toHaveTextContent('用户不存在'));
    expect(screen.getByRole('combobox')).toHaveAttribute('aria-label', '选择用户：用户不存在');
    expect(onLookup).toHaveBeenCalledTimes(1);
    expect(screen.getByRole('button', { name: '清除选择' })).toBeInTheDocument();
  });

  it('回显：返回的用户和要查的 id 对不上时按「没查到」处理，同一个 id 不再重发', async () => {
    const onLookup = vi.fn(
      (id: number) =>
        new Promise<UserOption>((resolve) => {
          // 每次请求 10ms：旧实现会在这段时间里一遍遍重发
          window.setTimeout(() => resolve({ id: id + 1000, username: 'someone-else', credits: 0 }), 10);
        })
    );
    renderWithApp(<UserSelect value={7} onChange={vi.fn()} onSearch={vi.fn()} onLookup={onLookup} />);

    await waitFor(() => expect(onLookup).toHaveBeenCalled());
    // 等 400ms 再数：旧实现会在这段时间里一遍遍重发
    await act(async () => {
      await new Promise((resolve) => window.setTimeout(resolve, 400));
    });

    expect(onLookup).toHaveBeenCalledTimes(1);
    const trigger = screen.getByRole('combobox');
    expect(trigger).toHaveTextContent('用户不存在');
    expect(trigger).not.toHaveTextContent('someone-else');
  });

  it('回显还没回来时打开下拉、搜索结果先到：不会把在途的回显重发一遍', async () => {
    let finishLookup: (user: UserOption | null) => void = () => {};
    const onLookup = vi.fn(
      () =>
        new Promise<UserOption | null>((resolve) => {
          finishLookup = resolve;
        })
    );
    const onSearch = vi.fn().mockResolvedValue([{ id: 5, username: 'dave', credits: 10 }]);
    const user = userEvent.setup();
    renderWithApp(<UserSelect value={9} onChange={vi.fn()} onSearch={onSearch} onLookup={onLookup} />);

    await waitFor(() => expect(onLookup).toHaveBeenCalledTimes(1));
    await user.click(screen.getByRole('combobox'));
    // 搜索结果到了，缓存被更新
    await screen.findByTestId('user-select-option-5');
    expect(onLookup).toHaveBeenCalledTimes(1);

    finishLookup({ id: 9, username: 'charlie', credits: 300 });
    await waitFor(() => expect(screen.getByRole('combobox')).toHaveTextContent('charlie'));
    expect(onLookup).toHaveBeenCalledTimes(1);
  });

  it('回显请求出错：触发按钮仍显示「用户 #id」并标出失败；展开后有失败行和「重试」，重试成功后显示用户名', async () => {
    let failing = true;
    const onLookup = vi
      .fn()
      .mockImplementation(() =>
        failing ? Promise.reject(new Error('boom')) : Promise.resolve({ id: 9, username: 'charlie', credits: 300 })
      );
    const user = userEvent.setup();
    renderWithApp(
      <UserSelect value={9} onChange={vi.fn()} onSearch={vi.fn().mockResolvedValue([])} onLookup={onLookup} />
    );

    await waitFor(() => expect(onLookup).toHaveBeenCalledTimes(1));
    const trigger = screen.getByRole('combobox');
    await waitFor(() => expect(trigger).toHaveAttribute('aria-invalid', 'true'));
    expect(trigger).toHaveTextContent('用户 #9');
    expect(trigger).toHaveAttribute('aria-label', '选择用户：用户 #9，用户信息加载失败');

    await user.click(trigger);
    expect(await screen.findByRole('alert')).toHaveTextContent('用户信息加载失败');

    failing = false;
    await user.click(screen.getByRole('button', { name: '重试' }));
    await waitFor(() => expect(trigger).toHaveTextContent('charlie'));
    expect(onLookup).toHaveBeenCalledTimes(2);
    await waitFor(() => expect(screen.queryByRole('alert')).not.toBeInTheDocument());
    // 带着「重试」按钮的那一行被拆掉了：焦点要回到搜索框，键盘才接得上
    expect(screen.getByTestId('user-select-input')).toHaveFocus();
  });

  it('搜索失败：显示失败态和「重试」，不显示成「没有匹配的用户」；点重试后恢复', async () => {
    let failing = true;
    const onSearch = vi
      .fn()
      .mockImplementation(() =>
        failing ? Promise.reject(new Error('500')) : Promise.resolve([{ id: 1, username: 'alice', credits: 1200 }])
      );
    const user = userEvent.setup();
    renderWithApp(<UserSelect value={null} onChange={vi.fn()} onSearch={onSearch} onLookup={noLookup()} />);

    await user.click(screen.getByRole('combobox'));
    await user.type(screen.getByTestId('user-select-input'), 'al');

    expect(await screen.findByRole('alert')).toHaveTextContent('用户列表加载失败');
    expect(screen.queryByText('没有匹配的用户')).not.toBeInTheDocument();
    expect(screen.queryByTestId('user-select-option-1')).not.toBeInTheDocument();
    // 下拉很窄时（会话页只有 192px）「重试」要能换行，失败文案不能被截断。
    // jsdom 量不了宽度，这里只守住结构；真实宽度下的效果在真浏览器里看过截图
    const alert = screen.getByRole('alert');
    expect(alert).toHaveClass('flex-wrap');
    expect(within(alert).getByText('用户列表加载失败')).not.toHaveClass('truncate');

    failing = false;
    await user.click(screen.getByRole('button', { name: '重试' }));
    expect(await screen.findByTestId('user-select-option-1')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    // 带着「重试」按钮的那一行被列表替换掉了：焦点要回到搜索框，接着就能用方向键和回车
    expect(screen.getByTestId('user-select-input')).toHaveFocus();
  });

  it('打开后、第一轮搜索回来之前显示加载中，不闪现「没有匹配的用户」', async () => {
    let finish: (items: UserOption[]) => void = () => {};
    const onSearch = vi.fn(
      () =>
        new Promise<UserOption[]>((resolve) => {
          finish = resolve;
        })
    );
    const user = userEvent.setup();
    renderWithApp(<UserSelect value={null} onChange={vi.fn()} onSearch={onSearch} onLookup={noLookup()} />);

    await user.click(screen.getByRole('combobox'));
    // 防抖的那 300ms 里、以及请求在途时，都是加载中
    expect(await screen.findByRole('status')).toHaveTextContent('加载中…');
    expect(screen.queryByText('没有匹配的用户')).not.toBeInTheDocument();
    await waitFor(() => expect(onSearch).toHaveBeenCalledTimes(1));
    expect(screen.queryByText('没有匹配的用户')).not.toBeInTheDocument();

    finish([]);
    expect(await screen.findByText('没有匹配的用户')).toBeInTheDocument();
    expect(screen.queryByRole('status')).not.toBeInTheDocument();
  });

  it('键盘：方向键在可选项之间移动高亮（跳过不可选的），回车选中高亮项，收起后焦点回到触发按钮', async () => {
    const onChange = vi.fn();
    const onSearch = vi.fn().mockResolvedValue([
      { id: 1, username: 'alice', credits: 1200 },
      { id: 2, username: 'bob', credits: 50, disabledReason: '没有 API Key' },
      { id: 3, username: 'carol', credits: 7 },
    ]);
    const user = userEvent.setup();
    renderWithApp(<UserSelect value={null} onChange={onChange} onSearch={onSearch} onLookup={noLookup()} />);

    await user.click(screen.getByRole('combobox'));
    await screen.findByTestId('user-select-option-1');
    const input = screen.getByTestId('user-select-input');
    const activeId = () => input.getAttribute('aria-activedescendant');
    const optionId = (id: number) => screen.getByTestId(`user-select-option-${id}`).id;
    // 打开后高亮第一项
    expect(activeId()).toBe(optionId(1));
    // 鼠标悬停不抢键盘的高亮：列表在指针不动的时候重绘（例如点完「重试」），浏览器会补发鼠标事件
    fireEvent.mouseEnter(screen.getByTestId('user-select-option-3'));
    expect(activeId()).toBe(optionId(1));

    await user.keyboard('{ArrowDown}');
    expect(activeId()).toBe(optionId(3));
    await user.keyboard('{ArrowDown}');
    expect(activeId()).toBe(optionId(1));
    await user.keyboard('{ArrowUp}');
    expect(activeId()).toBe(optionId(3));

    await user.keyboard('{Enter}');
    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange).toHaveBeenCalledWith(3);
    await waitFor(() => expect(screen.queryByTestId('user-select-input')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('combobox')).toHaveFocus());
  });

  it('Esc 只收起下拉并把焦点还给触发按钮，不改变已选的值', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    renderWithApp(
      <UserSelect value={null} onChange={onChange} onSearch={vi.fn().mockResolvedValue([])} onLookup={noLookup()} />
    );

    await user.click(screen.getByRole('combobox'));
    await screen.findByTestId('user-select-input');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('user-select-input')).not.toBeInTheDocument());
    await waitFor(() => expect(screen.getByRole('combobox')).toHaveFocus());
    expect(onChange).not.toHaveBeenCalled();
  });

  it('焦点在触发按钮上时按方向键下也能展开', async () => {
    const user = userEvent.setup();
    renderWithApp(
      <UserSelect value={null} onChange={vi.fn()} onSearch={vi.fn().mockResolvedValue([])} onLookup={noLookup()} />
    );

    screen.getByRole('combobox').focus();
    await user.keyboard('{ArrowDown}');

    expect(await screen.findByTestId('user-select-input')).toBeInTheDocument();
  });

  it('Tab 离开搜索框时收起下拉，不把焦点抢回触发按钮', async () => {
    const user = userEvent.setup();
    renderWithApp(
      <>
        <UserSelect value={null} onChange={vi.fn()} onSearch={vi.fn().mockResolvedValue([])} onLookup={noLookup()} />
        <button type="button" data-testid="after">
          后面的控件
        </button>
      </>
    );

    await user.click(screen.getByRole('combobox'));
    await screen.findByTestId('user-select-input');
    fireEvent.keyDown(screen.getByTestId('user-select-input'), { key: 'Tab' });
    // 按下 Tab 下拉就收起，不用等焦点真的离开
    await waitFor(() => expect(screen.queryByTestId('user-select-input')).not.toBeInTheDocument());
    // jsdom 不做 Tab 的默认行为：这里手动模拟浏览器把焦点移到下一个控件，
    // 收起之后的回焦不能把它抢回触发按钮
    screen.getByTestId('after').focus();
    await new Promise((resolve) => window.setTimeout(resolve, 30));

    expect(screen.getByTestId('after')).toHaveFocus();
    expect(screen.getByRole('combobox')).not.toHaveFocus();
  });

  it('收起再打开：直接显示上一次的结果，同时静默重搜一遍', async () => {
    const onSearch = vi.fn().mockResolvedValue([{ id: 1, username: 'alice', credits: 1200 }]);
    const user = userEvent.setup();
    renderWithApp(<UserSelect value={null} onChange={vi.fn()} onSearch={onSearch} onLookup={noLookup()} />);

    await user.click(screen.getByRole('combobox'));
    await screen.findByTestId('user-select-option-1');
    await user.keyboard('{Escape}');
    await waitFor(() => expect(screen.queryByTestId('user-select-input')).not.toBeInTheDocument());

    // 焦点已经回到触发按钮：回车重新打开，上一次的结果立刻可见，不用再等防抖
    await user.keyboard('{Enter}');
    expect(screen.getByTestId('user-select-option-1')).toBeInTheDocument();
    await waitFor(() => expect(onSearch).toHaveBeenCalledTimes(2));
  });

  it('清除按钮是独立的按钮，不再嵌在触发按钮里，可访问名称不变', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    renderWithApp(
      <UserSelect
        value={9}
        onChange={onChange}
        onSearch={vi.fn()}
        onLookup={vi.fn().mockResolvedValue({ id: 9, username: 'charlie', credits: 300 })}
      />
    );
    await waitFor(() => expect(screen.getByRole('combobox')).toHaveTextContent('charlie'));

    const clear = screen.getByRole('button', { name: '清除选择' });
    const trigger = screen.getByRole('combobox');
    expect(clear.tagName).toBe('BUTTON');
    expect(trigger).not.toContainElement(clear);
    expect(within(trigger).queryByRole('button')).toBeNull();

    await user.click(clear);
    expect(onChange).toHaveBeenCalledWith(null);
  });

  it('点「清除选择」后 onChange 收到 null，焦点回到触发按钮而不是丢到 body', async () => {
    const onChange = vi.fn();
    const user = userEvent.setup();
    renderWithApp(
      <UserSelect
        value={9}
        onChange={onChange}
        onSearch={vi.fn()}
        onLookup={vi.fn().mockResolvedValue({ id: 9, username: 'charlie', credits: 300 })}
      />
    );
    await waitFor(() => expect(screen.getByRole('combobox')).toHaveTextContent('charlie'));

    // 清除按钮点了就卸载（value 变 null）：焦点必须由 onClick 同步交给触发按钮
    await user.click(screen.getByRole('button', { name: '清除选择' }));
    expect(onChange).toHaveBeenCalledWith(null);
    expect(screen.getByRole('combobox')).toHaveFocus();
  });

  it('展开态的无障碍结构：弹层和 listbox 都有名称，option 直接挂在 listbox 下（axe 的 aria-dialog-name 等 5 条）', async () => {
    const onSearch = vi.fn().mockResolvedValue([
      { id: 1, username: 'alice', credits: 1200 },
      { id: 2, username: 'bob', credits: 50, disabledReason: '没有 API Key' },
      { id: 3, username: 'carol', credits: 7 },
    ]);
    const user = userEvent.setup();
    renderWithApp(<UserSelect value={null} onChange={vi.fn()} onSearch={onSearch} onLookup={noLookup()} />);

    await user.click(screen.getByRole('combobox'));
    const input = await screen.findByTestId('user-select-input');
    await screen.findByTestId('user-select-option-1');

    // aria-dialog-name：弹层容器有可读名称
    const dialog = screen.getByRole('dialog', { name: '选择用户' });
    // aria-input-field-name：listbox 有可读名称
    const listbox = within(dialog).getByRole('listbox', { name: '用户列表' });
    // aria-required-children / aria-required-parent / listitem：option 是 listbox 的直接子元素，中间没有 <li>
    const options = within(listbox).getAllByRole('option');
    expect(options.map((option) => option.getAttribute('data-testid'))).toEqual([
      'user-select-option-1',
      'user-select-option-2',
      'user-select-option-3',
    ]);
    for (const option of options) expect(option.parentElement).toBe(listbox);
    expect(dialog.querySelector('li')).toBeNull();
    expect(within(dialog).queryByRole('listitem')).toBeNull();
    // 输入框通过 aria-controls 指向 listbox，通过 aria-activedescendant 指向高亮的那一项
    expect(input).toHaveAttribute('aria-controls', listbox.id);
    expect(within(listbox).getByRole('option', { name: /alice/ })).toHaveAttribute(
      'id',
      input.getAttribute('aria-activedescendant')
    );
  });

  it('用色：占位文字和候选项的积分数压在 --accent 底上也要够对比度（jsdom 量不了，这里守住用到的类）', async () => {
    const onSearch = vi.fn().mockResolvedValue([
      { id: 1, username: 'alice', credits: 1200 },
      { id: 2, username: 'bob', credits: 50, disabledReason: '没有 API Key' },
      { id: 3, username: 'carol', credits: 7 },
    ]);
    const user = userEvent.setup();
    renderWithApp(<UserSelect value={null} onChange={vi.fn()} onSearch={onSearch} onLookup={noLookup()} />);

    // 占位文字：不用 muted-foreground——指针停在按钮上时底色是 --accent，浅色主题只有 4.39:1
    const placeholderText = screen.getByText('搜索并选择用户…');
    expect(placeholderText).toHaveClass('text-neutral-text');
    expect(placeholderText).not.toHaveClass('text-muted-foreground');

    await user.click(screen.getByRole('combobox'));
    await screen.findByTestId('user-select-option-1');

    // 高亮的那一项底色是 --accent：积分数跟着整行换成 accent-foreground
    const active = screen.getByTestId('user-select-option-1');
    expect(active).toHaveClass('bg-accent');
    expect(within(active).getByText('1,200')).toHaveClass('text-accent-foreground');
    // 没高亮的可选项：平时是 muted-foreground，悬停时换色（所以按钮带 group）
    const idle = screen.getByTestId('user-select-option-3');
    expect(idle).toHaveClass('group');
    expect(within(idle).getByText('7')).toHaveClass('text-muted-foreground', 'group-hover:text-accent-foreground');
  });
});
