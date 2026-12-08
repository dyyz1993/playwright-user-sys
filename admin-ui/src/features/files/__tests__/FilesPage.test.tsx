import { fireEvent, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { client } from '@/api/client';
import { ApiError } from '@/api/errors';
import { uploadWithProgress } from '@/api/upload';
import { TooltipProvider } from '@/components/ui/tooltip';
import { renderWithApp } from '@/test/render';
import FilesPage from '../components/FilesPage';

vi.mock('@/api/upload', () => ({
  uploadWithProgress: vi.fn(),
}));

const mockedUpload = vi.mocked(uploadWithProgress);

const sampleFiles = [
  {
    filename: '1-older.pdf',
    url: '/uploads/1-older.pdf',
    size: 2048,
    uploadedAt: '2026-12-06T10:00:00.000Z',
  },
  {
    filename: '2-newer.png',
    url: '/uploads/2-newer.png',
    size: 1228800,
    uploadedAt: '2026-12-07T02:00:00.000Z',
  },
];

function mockGetResponses(
  filesResp: { data?: unknown; error?: unknown; status?: number },
  configResp: { data?: unknown; error?: unknown; status?: number } = {
    data: { success: true, data: { limits: { maxUploadBytes: 104857600 } } },
  }
) {
  return vi.spyOn(client, 'GET').mockImplementation((async (path: string) => {
    if (path === '/api/files') {
      return {
        data: filesResp.data,
        error: filesResp.error,
        response: new Response(null, { status: filesResp.status ?? (filesResp.error ? 500 : 200) }),
      };
    }
    return {
      data: configResp.data,
      error: configResp.error,
      response: new Response(null, { status: configResp.status ?? (configResp.error ? 500 : 200) }),
    };
  }) as typeof client.GET);
}

describe('FilesPage', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    mockedUpload.mockReset();
  });

  it('renders title, max upload limit, sorted files, and opens preview on thumbnail click', async () => {
    mockGetResponses({ data: { success: true, data: sampleFiles } });
    renderWithApp(
      <TooltipProvider>
        <FilesPage />
      </TooltipProvider>,
      { route: '/files' }
    );

    expect(screen.getByRole('heading', { name: '文件管理' })).toBeInTheDocument();
    await waitFor(() => {
      expect(screen.getByText('已上传文件（2）')).toBeInTheDocument();
    });
    expect(screen.getByText('上传文件并获取访问链接；单个文件不超过 100.0 MB')).toBeInTheDocument();

    const rows = screen.getByTestId('files-table').querySelectorAll('tbody tr');
    expect(rows[0]).toHaveAttribute('data-row-id', '/uploads/2-newer.png');
    expect(rows[1]).toHaveAttribute('data-row-id', '/uploads/1-older.pdf');

    const thumb = screen.getByTestId('files-thumb');
    fireEvent.click(thumb);
    expect(screen.getByTestId('files-preview-title')).toHaveTextContent('2-newer.png');

    fireEvent.click(screen.getByTestId('files-preview-close'));
    await waitFor(() => {
      expect(screen.queryByTestId('files-preview')).not.toBeInTheDocument();
    });
  });

  it('renders empty state and error state with retry', async () => {
    mockGetResponses({ data: { success: true, data: [] } }, { error: { error: 'fail' }, status: 500 });
    const { unmount } = renderWithApp(
      <TooltipProvider>
        <FilesPage />
      </TooltipProvider>,
      { route: '/files' }
    );

    await waitFor(() => {
      expect(screen.getByTestId('files-table-empty')).toBeInTheDocument();
    });
    expect(screen.getByText('还没有上传文件')).toBeInTheDocument();
    expect(screen.getByText('上传文件并获取访问链接')).toBeInTheDocument();
    unmount();

    const getSpy = mockGetResponses({ error: { error: 'boom' }, status: 500 });
    renderWithApp(
      <TooltipProvider>
        <FilesPage />
      </TooltipProvider>,
      { route: '/files' }
    );
    await waitFor(() => {
      expect(screen.getByTestId('files-table-error')).toBeInTheDocument();
    });
    expect(screen.getByText('文件列表加载失败')).toBeInTheDocument();
    fireEvent.click(screen.getByTestId('error-retry'));
    expect(getSpy).toHaveBeenCalled();
  });

  it('handles upload success, client size limit error, and failure retry', async () => {
    mockGetResponses(
      { data: { success: true, data: sampleFiles } },
      { data: { success: true, data: { limits: { maxUploadBytes: 1024 } } } }
    );
    renderWithApp(
      <TooltipProvider>
        <FilesPage />
      </TooltipProvider>,
      { route: '/files' }
    );

    await waitFor(() => {
      expect(screen.getByText('已上传文件（2）')).toBeInTheDocument();
    });

    const input = screen.getByTestId('files-upload-input');
    const bigFile = new File([new Uint8Array(2048)], 'big.bin', { type: 'application/octet-stream' });
    fireEvent.change(input, { target: { files: [bigFile] } });

    expect(mockedUpload).not.toHaveBeenCalled();
    expect(screen.getByTestId('files-upload-task')).toHaveTextContent('文件大小超过限制（1.0 KB），请压缩后再上传');
    expect(screen.queryByTestId('files-upload-retry')).not.toBeInTheDocument();
    fireEvent.click(screen.getByTestId('files-upload-dismiss'));
    expect(screen.queryByTestId('files-upload-task')).not.toBeInTheDocument();

    mockedUpload.mockRejectedValueOnce(new ApiError(400, '不允许上传 .exe 类型的文件'));
    const smallFile = new File(['hello'], 'tool.exe', { type: 'application/octet-stream' });
    fireEvent.change(input, { target: { files: [smallFile] } });
    await waitFor(() => {
      expect(screen.getByTestId('files-upload-task')).toHaveTextContent('不允许上传 .exe 类型的文件');
    });

    mockedUpload.mockResolvedValueOnce({
      filename: 'tool.exe',
      savedFilename: '123-tool.exe',
      url: '/uploads/123-tool.exe',
      mimetype: 'application/octet-stream',
      size: 5,
    });
    fireEvent.click(screen.getByTestId('files-upload-retry'));
    await waitFor(() => {
      expect(screen.getByTestId('files-upload-task')).toHaveTextContent('上传成功');
    });
    expect(screen.getByTestId('files-upload-copy')).toBeInTheDocument();
    expect(screen.getByTestId('files-upload-open')).toHaveAttribute('href', '/uploads/123-tool.exe');
  });
});
