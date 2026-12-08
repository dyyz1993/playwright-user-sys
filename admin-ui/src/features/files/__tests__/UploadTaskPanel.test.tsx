import { render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { UploadTaskPanel } from '../components/UploadTaskPanel';

describe('UploadTaskPanel accessibility', () => {
  it('names uploading progress bar with the current file name', () => {
    render(
      <UploadTaskPanel
        task={{
          fileName: 'report.pdf',
          fileSize: 2048,
          status: 'uploading',
          loaded: 1024,
          progress: 50,
        }}
        onCancel={vi.fn()}
        onRetry={vi.fn()}
        onDismiss={vi.fn()}
      />
    );

    expect(screen.getByRole('progressbar', { name: 'report.pdf 上传进度' })).toBeInTheDocument();
  });
});
