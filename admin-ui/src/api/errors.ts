export class ApiError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = 'ApiError';
    this.status = status;
  }
}

/** 把 openapi-fetch 的失败结果归一成 ApiError：优先用后端返回的 error 文案 */
export function toApiError(response: Response | undefined, error: unknown): ApiError {
  if (error instanceof ApiError) return error;
  if (
    response &&
    typeof error === 'object' &&
    error !== null &&
    'error' in error &&
    typeof (error as { error: unknown }).error === 'string'
  ) {
    return new ApiError(response.status, (error as { error: string }).error);
  }
  if (response) return new ApiError(response.status, defaultMessageForStatus(response.status));
  return new ApiError(0, '网络连接失败，请检查网络后重试');
}

function defaultMessageForStatus(status: number): string {
  if (status === 401) return '登录已失效，请重新登录';
  if (status === 403) return '没有权限执行此操作';
  if (status === 404) return '请求的数据不存在';
  if (status === 429) return '操作过于频繁，请稍后再试';
  if (status >= 500) return `服务异常（${status}），请稍后再试`;
  return `请求失败（${status}）`;
}
