import { afterEach, describe, expect, it, vi } from 'vitest';
import { ApiError } from '../errors';
import { uploadWithProgress } from '../upload';

class MockXMLHttpRequest {
  static instances: MockXMLHttpRequest[] = [];
  method = '';
  url = '';
  responseType = '';
  status = 200;
  response: unknown = null;
  upload: { onprogress: ((ev: ProgressEvent) => void) | null } = { onprogress: null };
  onload: (() => void) | null = null;
  onerror: (() => void) | null = null;
  onabort: (() => void) | null = null;
  aborted = false;

  constructor() {
    MockXMLHttpRequest.instances.push(this);
  }

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }

  send() {
    // controlled by test
  }

  abort() {
    this.aborted = true;
    this.onabort?.();
  }
}

describe('uploadWithProgress', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    MockXMLHttpRequest.instances = [];
  });

  it('reports progress and resolves with payload.data on 200', async () => {
    vi.stubGlobal('XMLHttpRequest', MockXMLHttpRequest);
    const onProgress = vi.fn();
    const body = new FormData();
    const promise = uploadWithProgress('/api/files/upload', body, { onProgress });

    const xhr = MockXMLHttpRequest.instances[0];
    expect(xhr.method).toBe('POST');
    expect(xhr.url).toBe('/api/files/upload');

    xhr.upload.onprogress?.({ lengthComputable: true, loaded: 50, total: 100 } as ProgressEvent);
    expect(onProgress).toHaveBeenCalledWith({ loaded: 50, total: 100 });

    xhr.status = 200;
    xhr.response = { success: true, data: { filename: 'a.txt' } };
    xhr.onload?.();

    await expect(promise).resolves.toEqual({ filename: 'a.txt' });
  });

  it('rejects with ApiError using server error message on 400', async () => {
    vi.stubGlobal('XMLHttpRequest', MockXMLHttpRequest);
    const promise = uploadWithProgress('/api/files/upload', new FormData());
    const xhr = MockXMLHttpRequest.instances[0];
    xhr.status = 400;
    xhr.response = { success: false, error: '文件过大' };
    xhr.onload?.();

    await expect(promise).rejects.toEqual(new ApiError(400, '文件过大'));
  });

  it('rejects with ApiError on network error', async () => {
    vi.stubGlobal('XMLHttpRequest', MockXMLHttpRequest);
    const promise = uploadWithProgress('/api/files/upload', new FormData());
    MockXMLHttpRequest.instances[0].onerror?.();

    await expect(promise).rejects.toMatchObject({ status: 0, message: '网络连接失败，请检查网络后重试' });
  });

  it('aborts request when AbortSignal aborts', async () => {
    vi.stubGlobal('XMLHttpRequest', MockXMLHttpRequest);
    const controller = new AbortController();
    const promise = uploadWithProgress('/api/files/upload', new FormData(), { signal: controller.signal });
    controller.abort();

    expect(MockXMLHttpRequest.instances[0].aborted).toBe(true);
    await expect(promise).rejects.toMatchObject({ status: 0, message: '上传已取消' });
  });
});
