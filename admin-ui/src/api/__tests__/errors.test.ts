import { describe, expect, it } from 'vitest';
import { ApiError, toApiError } from '../errors';

describe('ApiError', () => {
  it('带上状态码和文案', () => {
    const error = new ApiError(404, '请求的数据不存在');
    expect(error.status).toBe(404);
    expect(error.message).toBe('请求的数据不存在');
    expect(error.name).toBe('ApiError');
    expect(error).toBeInstanceOf(Error);
  });
});

describe('toApiError', () => {
  it('已经是 ApiError 的原样返回', () => {
    const original = new ApiError(409, '用户还有进行中的会话');
    expect(toApiError(undefined, original)).toBe(original);
  });

  it('优先用后端返回的 error 文案', () => {
    const response = new Response(null, { status: 400 });
    const error = toApiError(response, { error: '用户名已存在' });
    expect(error).toBeInstanceOf(ApiError);
    expect(error.status).toBe(400);
    expect(error.message).toBe('用户名已存在');
  });

  it('没有 error 字段时按状态码给默认文案', () => {
    expect(toApiError(new Response(null, { status: 401 }), {}).message).toBe('登录已失效，请重新登录');
    expect(toApiError(new Response(null, { status: 403 }), undefined).message).toBe('没有权限执行此操作');
    expect(toApiError(new Response(null, { status: 404 }), null).message).toBe('请求的数据不存在');
    expect(toApiError(new Response(null, { status: 429 }), {}).message).toBe('操作过于频繁，请稍后再试');
    expect(toApiError(new Response(null, { status: 500 }), {}).message).toBe('服务异常（500），请稍后再试');
    expect(toApiError(new Response(null, { status: 418 }), {}).message).toBe('请求失败（418）');
  });

  it('没有响应时是网络错误', () => {
    const error = toApiError(undefined, new TypeError('failed to fetch'));
    expect(error.status).toBe(0);
    expect(error.message).toBe('网络连接失败，请检查网络后重试');
  });
});
