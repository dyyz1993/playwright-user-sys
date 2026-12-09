import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { UploadZone } from '../components/UploadZone';

describe('UploadZone', () => {
  it('triggers hidden file input on click and keyboard Enter / Space', () => {
    const onFilePicked = vi.fn();
    render(<UploadZone maxUploadBytes={104857600} onFilePicked={onFilePicked} />);
    const zone = screen.getByTestId('files-upload-zone');
    const input = screen.getByTestId('files-upload-input') as HTMLInputElement;
    const clickSpy = vi.spyOn(input, 'click');

    // 可读名称取区内可见文字（WCAG 2.5.3），不再写 aria-label；隐藏的文件输入框是上传区的兄弟节点
    expect(zone).not.toHaveAttribute('aria-label');
    expect(input.closest('[role="button"]')).toBeNull();
    expect(screen.getByText('单个文件不超过 100.0 MB')).toBeInTheDocument();

    fireEvent.click(zone);
    fireEvent.keyDown(zone, { key: 'Enter' });
    fireEvent.keyDown(zone, { key: ' ' });
    expect(clickSpy).toHaveBeenCalledTimes(3);
  });

  it('handles dragover highlight and drop with first file', () => {
    const onFilePicked = vi.fn();
    render(<UploadZone onFilePicked={onFilePicked} />);
    const zone = screen.getByTestId('files-upload-zone');

    const prevented = !fireEvent.dragOver(zone);
    expect(prevented).toBe(true);

    const file1 = new File(['a'], 'a.txt', { type: 'text/plain' });
    const file2 = new File(['b'], 'b.txt', { type: 'text/plain' });
    fireEvent.drop(zone, { dataTransfer: { files: [file1, file2] } });
    expect(onFilePicked).toHaveBeenCalledWith(file1, 2);
  });

  it('ignores click, keyboard, and drop when disabled', () => {
    const onFilePicked = vi.fn();
    render(<UploadZone disabled onFilePicked={onFilePicked} />);
    const zone = screen.getByTestId('files-upload-zone');
    const input = screen.getByTestId('files-upload-input') as HTMLInputElement;
    const clickSpy = vi.spyOn(input, 'click');

    expect(screen.getByText('上传中…')).toBeInTheDocument();
    fireEvent.click(zone);
    fireEvent.keyDown(zone, { key: 'Enter' });
    expect(clickSpy).not.toHaveBeenCalled();

    const file = new File(['a'], 'a.txt', { type: 'text/plain' });
    fireEvent.drop(zone, { dataTransfer: { files: [file] } });
    expect(onFilePicked).toHaveBeenCalledWith(file, 1);
  });
});
