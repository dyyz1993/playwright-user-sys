import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { renderHook, waitFor } from '@testing-library/react';
import { createElement, type ReactNode } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '@/api/errors';
import { uploadWithProgress } from '@/api/upload';
import { useUploadFileMutation } from '../api';

vi.mock('@/api/upload', () => ({
  uploadWithProgress: vi.fn(),
}));

const mockedUpload = vi.mocked(uploadWithProgress);

describe('useUploadFileMutation', () => {
  beforeEach(() => {
    mockedUpload.mockReset();
  });

  it('uploads file with FormData and invalidates files query on success', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    mockedUpload.mockResolvedValue({
      filename: 'hello.txt',
      savedFilename: '1733599200123-hello.txt',
      url: '/uploads/1733599200123-hello.txt',
      mimetype: 'text/plain',
      size: 5,
    });

    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    const { result } = renderHook(() => useUploadFileMutation(), { wrapper });
    const file = new File(['hello'], 'hello.txt', { type: 'text/plain' });

    const data = await result.current.mutateAsync({ file });
    expect(data.url).toBe('/uploads/1733599200123-hello.txt');
    expect(mockedUpload).toHaveBeenCalledTimes(1);
    const [path, body] = mockedUpload.mock.calls[0];
    expect(path).toBe('/api/files/upload');
    expect(body).toBeInstanceOf(FormData);
    expect(body.get('file')).toBe(file);

    await waitFor(() => {
      expect(invalidateSpy).toHaveBeenCalledWith({ queryKey: ['files'] });
    });
  });

  it('rethrows ApiError without invalidating files query on failure', async () => {
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
    });
    const invalidateSpy = vi.spyOn(queryClient, 'invalidateQueries');
    const err = new ApiError(400, '不允许上传 .exe 类型的文件');
    mockedUpload.mockRejectedValue(err);

    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client: queryClient }, children);
    const { result } = renderHook(() => useUploadFileMutation(), { wrapper });
    const file = new File(['x'], 'tool.exe', { type: 'application/octet-stream' });

    await expect(result.current.mutateAsync({ file })).rejects.toBe(err);
    expect(invalidateSpy).not.toHaveBeenCalled();
  });
});
