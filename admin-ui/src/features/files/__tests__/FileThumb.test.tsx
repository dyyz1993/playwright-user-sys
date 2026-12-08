import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { TooltipProvider } from '@/components/ui/tooltip';
import { THUMBNAIL_MAX_BYTES } from '../constants';
import { FileThumb } from '../components/FileThumb';
import type { FileListItem } from '../types';

function makeFile(overrides: Partial<FileListItem> = {}): FileListItem {
  return {
    filename: 'home.png',
    url: '/uploads/1-home.png',
    size: 1024,
    uploadedAt: '2026-12-07T02:00:00.000Z',
    ...overrides,
  };
}

describe('FileThumb', () => {
  it('renders lazy image button and falls back to Image icon on error', () => {
    const onPreview = vi.fn();
    const file = makeFile();
    render(
      <TooltipProvider>
        <FileThumb file={file} onPreview={onPreview} />
      </TooltipProvider>
    );
    const btn = screen.getByTestId('files-thumb');
    expect(btn).toHaveAttribute('data-kind', 'image');
    expect(btn).toHaveAttribute('aria-label', '预览 home.png');

    const img = screen.getByRole('img', { name: 'home.png' });
    expect(img).toHaveAttribute('loading', 'lazy');
    expect(img).toHaveAttribute('decoding', 'async');
    expect(img).toHaveAttribute('src', '/uploads/1-home.png');

    fireEvent.click(btn);
    expect(onPreview).toHaveBeenCalledWith(file, btn);

    fireEvent.error(img);
    expect(screen.queryByRole('img')).not.toBeInTheDocument();
  });

  it('renders image-large button without img tag for images over 8 MB', () => {
    const onPreview = vi.fn();
    const file = makeFile({ filename: 'huge.png', url: '/uploads/huge.png', size: THUMBNAIL_MAX_BYTES + 1 });
    render(
      <TooltipProvider>
        <FileThumb file={file} onPreview={onPreview} />
      </TooltipProvider>
    );
    const btn = screen.getByTestId('files-thumb');
    expect(btn).toHaveAttribute('data-kind', 'image-large');
    expect(screen.queryByRole('img')).not.toBeInTheDocument();

    fireEvent.click(btn);
    expect(onPreview).toHaveBeenCalledWith(file, btn);
  });

  it('renders non-clickable span without files-thumb for non-image files', () => {
    const onPreview = vi.fn();
    const file = makeFile({ filename: 'report.pdf', url: '/uploads/report.pdf' });
    const { container } = render(
      <TooltipProvider>
        <FileThumb file={file} onPreview={onPreview} />
      </TooltipProvider>
    );
    expect(screen.queryByTestId('files-thumb')).not.toBeInTheDocument();
    expect(container.querySelector('button')).toBeNull();
    expect(container.querySelector('span[aria-hidden="true"]')).not.toBeNull();
  });
});
