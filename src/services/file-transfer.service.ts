import { z } from 'zod';
import { logger } from '@shared/utils/logger.js';
import type { FileInjectResponse } from '@shared/types/grpc.js';

/**
 * manager 侧文件传输入参的校验。machine 端的 gRPC handler 还会再校验一遍（那边才是最后一道门），
 * 这里是为了在发 gRPC 之前就把明显不对的输入挡回去，错误信息更直接。
 */

/** 含 ASCII 控制字符（0x00~0x1f、0x7f）→ true。不用正则写是为了避开 no-control-regex */
function hasControlChars(value: string): boolean {
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code < 32 || code === 127) return true;
  }
  return false;
}

const MAX_UPLOAD_BYTES = 100 * 1024 * 1024; // 100MB
const MAX_SELECTOR = 2048;

/** session id 由 manager 生成（uuid） */
const sessionIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, 'session_id 只能包含字母、数字、- 和 _');

/** 文件名先取 basename，再要求不含路径分隔符 / 控制字符 */
const filenameSchema = z
  .string()
  .max(510)
  .transform((value) => value.split(/[\\/]/).pop() ?? '')
  .refine((value) => value.length <= 255, 'filename 最长 255 个字符')
  .refine((value) => !/[\\/]/.test(value) && !hasControlChars(value), 'filename 不能包含路径分隔符或控制字符');

/** machine_file_path 是 machine 上的绝对路径；manager 这边没法判断它是否越界（machine 侧会卡），只挡明显乱的值 */
const machineFilePathSchema = z
  .string()
  .min(1, 'machineFilePath 不能为空')
  .max(1024, 'machineFilePath 最长 1024 个字符')
  .refine((value) => !hasControlChars(value), 'machineFilePath 不能包含控制字符');

const httpUrlSchema = z
  .string()
  .min(1, 'url 不能为空')
  .max(2048, 'url 最长 2048 个字符')
  .refine((value) => {
    if (!/^https?:\/\//i.test(value)) return false;
    try {
      const parsed = new URL(value);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:';
    } catch {
      return false;
    }
  }, 'url 必须是 http(s) 地址');

const transferToMachineInputSchema = z.object({
  sessionId: sessionIdSchema,
  filename: filenameSchema,
  size: z.number().int().max(MAX_UPLOAD_BYTES, `文件大小超过限制 (100MB)`),
});

const downloadAndInjectInputSchema = z.object({
  sessionId: sessionIdSchema,
  url: httpUrlSchema,
  selector: z.string().max(MAX_SELECTOR, `selector 最长 ${MAX_SELECTOR} 个字符`),
  frameSelector: z.string().max(MAX_SELECTOR).optional(),
  filename: filenameSchema.optional(),
  timeout: z.number().int().min(1000).max(600000).optional(),
});

const injectFileInputSchema = z.object({
  sessionId: sessionIdSchema,
  machineFilePath: machineFilePathSchema,
  selector: z.string().max(MAX_SELECTOR, `selector 最长 ${MAX_SELECTOR} 个字符`),
  frameSelector: z.string().max(MAX_SELECTOR).optional(),
});

export class FileTransferService {
  async transferToMachine(
    fileBuffer: Buffer,
    filename: string,
    sessionId: string,
    machineId: string
  ): Promise<{ success: boolean; machineFilePath?: string; size?: number; error?: string }> {
    // 这个方法对调用方的约定是"失败返回 { success: false }"而不是抛错，所以校验失败也走同一条返回路径
    const parsed = transferToMachineInputSchema.safeParse({ sessionId, filename, size: fileBuffer.length });
    if (!parsed.success) {
      const errMsg = parsed.error.issues.map((issue) => issue.message).join(', ');
      logger.warn(`文件传输入参无效 (${sessionId}, ${filename}): ${errMsg}`);
      return { success: false, error: errMsg };
    }
    try {
      const { connectionManager } = await import('./machine-grpc/index.js');
      const result = await connectionManager.transferFile(machineId, sessionId, parsed.data.filename, fileBuffer);
      logger.info(`文件传输成功: ${filename} → Machine ${machineId}`);
      return {
        success: result.success,
        machineFilePath: result.machine_file_path,
        size: result.size,
        error: result.error || undefined,
      };
    } catch (error: unknown) {
      const errMsg = error instanceof Error ? error.message : String(error);
      logger.error(`文件传输失败: ${filename} → Machine ${machineId}:`, error);
      return { success: false, error: errMsg };
    }
  }

  async downloadAndInject(
    sessionId: string,
    machineId: string,
    url: string,
    selector: string,
    options?: { frameSelector?: string; filename?: string; timeout?: number }
  ): Promise<FileInjectResponse> {
    // 校验失败抛 ZodError，controller 会映射成 400；校验通过后仍然原样转发，不改字段形状
    downloadAndInjectInputSchema.parse({ sessionId, url, selector, ...options });
    const { connectionManager } = await import('./machine-grpc/index.js');
    const result = await connectionManager.downloadAndInjectFile(machineId, {
      sessionId,
      url,
      selector,
      ...options,
    });
    logger.info(`URL 文件注入: ${url} → session ${sessionId}`);
    return result;
  }

  async injectFile(
    sessionId: string,
    machineId: string,
    machineFilePath: string,
    selector: string,
    frameSelector?: string
  ): Promise<FileInjectResponse> {
    injectFileInputSchema.parse({ sessionId, machineFilePath, selector, frameSelector });
    const { connectionManager } = await import('./machine-grpc/index.js');
    const result = await connectionManager.injectFile(machineId, {
      sessionId,
      machineFilePath,
      selector,
      frameSelector,
    });
    logger.info(`文件注入: ${machineFilePath} → session ${sessionId}`);
    return {
      success: result.success,
      error: result.error || '',
      machine_file_path: result.machine_file_path || '',
      filename: result.filename || '',
      size: result.size || 0,
    };
  }
}

export const fileTransferService = new FileTransferService();
