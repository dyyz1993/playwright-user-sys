import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { UploadZone } from '../UploadZone';

function makeFile(name = 'a.txt') {
  return new File(['hello'], name, { type: 'text/plain' });
}

describe('UploadZone 可访问性与交互', () => {
  it('隐藏的文件输入框在上传区外面（兄弟节点），不嵌套在 role=button 里', () => {
    render(<UploadZone onFilePicked={vi.fn()} />);
    const zone = screen.getByTestId('files-upload-zone');
    const input = document.querySelector('input[type="file"]');
    expect(input).not.toBeNull();
    // axe nested-interactive：role=button 内不得再有交互控件
    expect(input?.closest('[role="button"]')).toBeNull();
    expect(zone.contains(input)).toBe(false);
    expect(input?.getAttribute('aria-hidden')).toBe('true');
  });

  it('上传区不写 aria-label，可读名称就是区内的可见文字（axe label / label-content-name-mismatch）', () => {
    render(<UploadZone onFilePicked={vi.fn()} />);
    const zone = screen.getByTestId('files-upload-zone');
    expect(zone).not.toHaveAttribute('aria-label');
    // 可读名称 = 可见文字：只有「点击选择文件，或把文件拖到这里」这句可见文字能匹配到按钮
    expect(screen.getByRole('button', { name: '点击选择文件，或把文件拖到这里' })).toBe(zone);
  });

  it('点击上传区仍然触发文件选择框', () => {
    render(<UploadZone onFilePicked={vi.fn()} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const clickSpy = vi.spyOn(input, 'click').mockImplementation(() => {});
    fireEvent.click(screen.getByTestId('files-upload-zone'));
    expect(clickSpy).toHaveBeenCalledTimes(1);
  });

  it('键盘 Enter / 空格在上传区上触发文件选择框', () => {
    render(<UploadZone onFilePicked={vi.fn()} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    const clickSpy = vi.spyOn(input, 'click').mockImplementation(() => {});
    const zone = screen.getByTestId('files-upload-zone');
    fireEvent.keyDown(zone, { key: 'Enter' });
    fireEvent.keyDown(zone, { key: ' ' });
    expect(clickSpy).toHaveBeenCalledTimes(2);
  });

  it('拖拽文件到上传区仍然回调 onFilePicked', () => {
    const onFilePicked = vi.fn();
    render(<UploadZone onFilePicked={onFilePicked} />);
    const zone = screen.getByTestId('files-upload-zone');
    const file = makeFile('dropped.txt');
    fireEvent.drop(zone, { dataTransfer: { files: [file] } });
    expect(onFilePicked).toHaveBeenCalledWith(file, 1);
  });

  it('通过隐藏输入框选择文件仍然回调 onFilePicked，disabled 时点击上传区不触发', () => {
    const onFilePicked = vi.fn();
    const { rerender } = render(<UploadZone onFilePicked={onFilePicked} />);
    const input = document.querySelector('input[type="file"]') as HTMLInputElement;
    fireEvent.change(input, { target: { files: [makeFile('picked.txt')] } });
    expect(onFilePicked).toHaveBeenCalledTimes(1);

    rerender(<UploadZone onFilePicked={onFilePicked} disabled />);
    const input2 = document.querySelector('input[type="file"]') as HTMLInputElement;
    const clickSpy = vi.spyOn(input2, 'click').mockImplementation(() => {});
    fireEvent.click(screen.getByTestId('files-upload-zone'));
    expect(clickSpy).not.toHaveBeenCalled();
  });
});
