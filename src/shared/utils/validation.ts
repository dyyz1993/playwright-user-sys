import { ZodError, ZodIssue } from 'zod';

function issueText(issue: ZodIssue): string {
  // 未知字段要把字段名带出来，调用方才知道是哪个字段写错了
  if (issue.code === 'unrecognized_keys') {
    return `包含未知字段: ${issue.keys.join(', ')}`;
  }
  return issue.message;
}

/**
 * 把 Zod 的 issue 列表拼成一句话，用于 400 响应里的 error 文案
 * （沿用接口既有的 "无效的请求数据: ..." 格式：只拼 message，不带字段路径）
 */
export function formatZodIssues(error: ZodError): string {
  return error.issues.map(issueText).join(', ');
}

/** 结构化的校验明细（字段路径 + 原因），给需要 details 字段的响应用 */
export function zodIssueDetails(error: ZodError): Array<{ path: string; message: string }> {
  return error.issues.map((issue) => ({
    path: issue.path.join('.'),
    message: issueText(issue),
  }));
}
