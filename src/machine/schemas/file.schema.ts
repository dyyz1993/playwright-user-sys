import { z } from 'zod';
import { resolvePathInsideRoots } from '../grpc/launch-request.schema.js';

/**
 * 会被拼进 path.join(tempDir, ...) 的 id。
 * session id 是 uuid；file id 是服务端生成的文件名或客户端传来的标识，只放行安全字符。
 */
export const SESSION_ID_PATTERN = /^[A-Za-z0-9_-]{1,128}$/;
export const SESSION_ID_MAX_LENGTH = 128;

export const safeSessionIdSchema = z
  .string()
  .regex(SESSION_ID_PATTERN, 'sessionId 只能包含字母、数字、下划线、连字符（1-128 位）');

/**
 * 只允许字母（含中文等 Unicode 字母）、数字、点、下划线、连字符：不能有路径分隔符、空白和控制字符。
 * 保留 Unicode 字母是因为 viewer 的 fileId 是"<时间戳>-<随机数>-<原始文件名>"，中文文件名必须能注入。
 */
const isSafeFileId = (value: string): boolean => /^[\p{L}\p{N}._-]+$/u.test(value) && value !== '.' && value !== '..';

/** 文件 id：不能含路径分隔符 / 空白 / 控制字符，也不能是 `.` / `..` */
export const safeFileIdSchema = z
  .string()
  .max(255)
  .refine(isSafeFileId, 'fileId 只能包含字母、数字、点、下划线、连字符');

/** 截图等静态文件的服务端文件名（不经过 path.basename 时的兜底格式校验） */
export const safeStorageNameSchema = z
  .string()
  .min(1)
  .max(255)
  .refine((value) => isSafeFileId(value) && !value.startsWith('.'), '非法的文件名');

/**
 * 路径必须落在任一根目录内（含根本身）。
 * 根目录与目标都会被 path.resolve，所以 `/tmpfoo` 不会被 `/tmp` 误放行。
 */
export function isPathInsideRoots(targetPath: string, roots: readonly string[]): boolean {
  return resolvePathInsideRoots(targetPath, roots) !== null;
}
