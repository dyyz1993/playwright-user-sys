import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PLAYGROUND_ENDPOINTS } from '../api';
import { EndpointParamForm } from '../components/EndpointParamForm';
import type { EndpointFormValues } from '../types';
import { defaultFormValues, validateEndpointForm } from '../utils';

function endpoint(id: string) {
  const found = PLAYGROUND_ENDPOINTS.find((item) => item.id === id);
  if (!found) throw new Error(`端点目录里没有 ${id}`);
  return found;
}

function renderForm(endpointId: string, patch: Partial<EndpointFormValues> = {}) {
  const target = endpoint(endpointId);
  const values = { ...defaultFormValues(target), ...patch };
  const onChange = vi.fn();
  const onSend = vi.fn();
  render(
    <EndpointParamForm
      endpoint={target}
      values={values}
      validation={validateEndpointForm(target, values)}
      onChange={onChange}
      onSend={onSend}
    />
  );
  return { onChange, onSend, values };
}

describe('EndpointParamForm', () => {
  it('路径参数留空：输入框标成出错，并用 aria-describedby 指向「请填写会话 ID」（AC-playground-18）', () => {
    renderForm('session-get');

    const input = screen.getByTestId('playground-path-param');
    expect(input).toHaveAttribute('data-param-name', 'id');
    expect(input).toHaveAttribute('aria-invalid', 'true');
    const alert = screen.getByRole('alert');
    expect(alert).toHaveTextContent('请填写会话 ID');
    expect(alert.id).toBe('playground-path-session-get-id-error');
    expect(input).toHaveAttribute('aria-describedby', alert.id);
    expect(screen.getByLabelText('会话 ID')).toBe(input);
  });

  it('路径参数填了就没有错误提示', () => {
    renderForm('session-get', { pathParams: { id: 'abc' } });

    expect(screen.queryByRole('alert')).toBeNull();
    expect(screen.getByTestId('playground-path-param')).not.toHaveAttribute('aria-invalid');
  });

  it('输入路径参数时把新值交给 onChange（校验在输入时即时重算）', () => {
    const { onChange } = renderForm('session-get');

    fireEvent.change(screen.getByTestId('playground-path-param'), { target: { value: 'a b' } });

    expect(onChange).toHaveBeenCalledTimes(1);
    expect(onChange.mock.calls[0][0]).toEqual({ pathParams: { id: 'a b' }, body: '', file: null });
  });

  it('JSON 请求体不合法：文本框下方红字「请求体不是合法的 JSON」（AC-playground-19）', () => {
    renderForm('session-create', { body: '{' });

    const textarea = screen.getByTestId('playground-json-body');
    expect(textarea).toHaveAttribute('aria-invalid', 'true');
    expect(screen.getByRole('alert')).toHaveTextContent('请求体不是合法的 JSON');
    // 出错时读屏软件要连着读出错误和字段提示
    expect(textarea.getAttribute('aria-describedby')?.split(' ')).toEqual([
      'playground-json-body-error',
      'playground-json-body-hint',
    ]);
    expect(screen.getByLabelText('请求体（JSON）')).toBe(textarea);
  });

  it('JSON 请求体合法时没有错误；字段提示通过 aria-describedby 关联', () => {
    renderForm('session-create');

    expect(screen.queryByRole('alert')).toBeNull();
    const textarea = screen.getByTestId('playground-json-body');
    expect(textarea).not.toHaveAttribute('aria-invalid');
    const hint = screen.getByText(/可选字段：userAgent、proxy/);
    expect(hint.id).toBe('playground-json-body-hint');
    expect(textarea).toHaveAttribute('aria-describedby', hint.id);
  });

  it('改请求体时把新文本交给 onChange', () => {
    const { onChange } = renderForm('session-create');

    fireEvent.change(screen.getByTestId('playground-json-body'), { target: { value: '{"headless":false}' } });

    expect(onChange.mock.calls[0][0]).toEqual(expect.objectContaining({ body: '{"headless":false}' }));
  });

  it('文件没选时提示「未选择文件」；选了以后显示文件名并交给 onChange（AC-playground-30）', () => {
    const { onChange } = renderForm('file-upload');
    expect(screen.getByText('未选择文件')).toBeInTheDocument();
    expect(screen.getByLabelText('上传文件')).toHaveAttribute('type', 'file');

    const file = new File(['hello'], 'hello.txt', { type: 'text/plain' });
    fireEvent.change(screen.getByTestId('playground-file-input'), { target: { files: [file] } });

    expect(onChange.mock.calls[0][0]).toEqual(expect.objectContaining({ file }));
  });

  it('选了文件以后显示文件名', () => {
    renderForm('file-upload', { file: new File(['hello'], 'hello.txt', { type: 'text/plain' }) });

    expect(screen.getByText('hello.txt')).toBeInTheDocument();
    expect(screen.queryByText('未选择文件')).toBeNull();
  });

  it('没有参数的端点显示「这个接口不需要参数」，不渲染任何输入框', () => {
    renderForm('auth-verify');

    expect(screen.getByText('这个接口不需要参数')).toBeInTheDocument();
    expect(screen.queryByTestId('playground-path-param')).toBeNull();
    expect(screen.queryByTestId('playground-json-body')).toBeNull();
    expect(screen.queryByTestId('playground-file-input')).toBeNull();
  });

  it('请求体里按 Ctrl+Enter / ⌘+Enter 发送，普通回车不发送（AC-playground-49）', () => {
    const { onSend } = renderForm('session-create');
    const textarea = screen.getByTestId('playground-json-body');

    // dispatchEvent 返回 false = 事件被 preventDefault 了
    expect(fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true })).toBe(false);
    expect(fireEvent.keyDown(textarea, { key: 'Enter', metaKey: true })).toBe(false);
    expect(onSend).toHaveBeenCalledTimes(2);

    expect(fireEvent.keyDown(textarea, { key: 'Enter' })).toBe(true);
    expect(fireEvent.keyDown(textarea, { key: 'Enter', shiftKey: true })).toBe(true);
    expect(fireEvent.keyDown(textarea, { key: 'Enter', ctrlKey: true, shiftKey: true })).toBe(false);
    expect(onSend).toHaveBeenCalledTimes(3);
  });

  it('没有请求体的端点不响应 Ctrl+Enter（没有文本框）', () => {
    const { onSend } = renderForm('session-get');

    fireEvent.keyDown(screen.getByTestId('playground-path-param'), { key: 'Enter', ctrlKey: true });

    expect(onSend).not.toHaveBeenCalled();
  });
});
