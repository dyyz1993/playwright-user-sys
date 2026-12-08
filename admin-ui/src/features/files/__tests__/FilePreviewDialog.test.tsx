import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { FilePreviewDialog } from '../components/FilePreviewDialog';
import type { FileListItem } from '../types';

const files: FileListItem[] = [
  { filename: 'first.png', url: '/uploads/1-first.png', size: 1024, uploadedAt: '2026-12-07T02:00:00.000Z' },
  { filename: 'doc.pdf', url: '/uploads/2-doc.pdf', size: 2048, uploadedAt: '2026-12-07T01:00:00.000Z' },
  { filename: 'second.jpg', url: '/uploads/3-second.jpg', size: 4096, uploadedAt: '2026-12-07T00:00:00.000Z' },
];

describe('FilePreviewDialog', () => {
  it('opens on clicked image, supports prev/next buttons and arrow keys', () => {
    const onPreviewChange = vi.fn();
    render(<FilePreviewDialog files={files} previewUrl="/uploads/3-second.jpg" onPreviewChange={onPreviewChange} />);

    expect(screen.getByTestId('files-preview')).toBeInTheDocument();
    expect(screen.getByTestId('files-preview-title')).toHaveTextContent('second.jpg');
    expect(screen.getByTestId('files-preview-pos')).toHaveTextContent('2 / 2');
    expect(screen.getByTestId('files-preview-next')).toBeDisabled();
    expect(screen.getByTestId('files-preview-prev')).not.toBeDisabled();

    fireEvent.click(screen.getByTestId('files-preview-prev'));
    expect(onPreviewChange).toHaveBeenCalledWith('/uploads/1-first.png');

    fireEvent.keyDown(screen.getByTestId('files-preview'), { key: 'ArrowLeft' });
    expect(onPreviewChange).toHaveBeenCalledWith('/uploads/1-first.png');
  });

  it('falls back to first image when previewUrl is missing from list', () => {
    const onPreviewChange = vi.fn();
    render(<FilePreviewDialog files={files} previewUrl="/uploads/deleted.png" onPreviewChange={onPreviewChange} />);

    expect(screen.getByTestId('files-preview-title')).toHaveTextContent('first.png');
    expect(screen.getByTestId('files-preview-pos')).toHaveTextContent('1 / 2');
    expect(screen.getByTestId('files-preview-prev')).toBeDisabled();
  });

  it('toggles zoom on image click and shows error fallback when image fails to load', () => {
    const onPreviewChange = vi.fn();
    render(<FilePreviewDialog files={files} previewUrl="/uploads/1-first.png" onPreviewChange={onPreviewChange} />);

    const imgWrap = screen.getByTestId('files-preview-img');
    const img = screen.getByRole('img', { name: 'first.png' });
    fireEvent.load(img);
    expect(imgWrap.className).toContain('cursor-zoom-in');
    fireEvent.click(imgWrap);
    expect(imgWrap.className).toContain('cursor-zoom-out');

    fireEvent.error(img);
    expect(screen.getByText('图片加载失败')).toBeInTheDocument();
  });

  it('renders open link with noreferrer noopener and closes on close button', () => {
    const onPreviewChange = vi.fn();
    render(<FilePreviewDialog files={files} previewUrl="/uploads/1-first.png" onPreviewChange={onPreviewChange} />);

    const openLink = screen.getByTestId('files-preview-open');
    expect(openLink).toHaveAttribute('href', '/uploads/1-first.png');
    expect(openLink).toHaveAttribute('rel', 'noreferrer noopener');

    fireEvent.click(screen.getByTestId('files-preview-close'));
    expect(onPreviewChange).toHaveBeenCalledWith(null);
  });
});
