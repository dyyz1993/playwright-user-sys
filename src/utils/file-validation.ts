import { fileUploadMetaSchema, MAX_FILE_SIZE } from '../schemas/file.schema.js';

export { MAX_FILE_SIZE };

/**
 * 校验一次上传的元数据（文件名 / mimetype / 真实字节数）。
 * 规则定义在 schemas/file.schema.ts，这里只负责把 Zod 的 issue 拼成一句话抛出，保持原有签名和 400 文案。
 *
 * @param _mimetype 客户端自报、可伪造，只做长度兜底，不参与放行判断
 */
export function validateFileUpload(filename: string, _mimetype: string, size: number): void {
  const result = fileUploadMetaSchema.safeParse({ filename, mimetype: _mimetype, size });
  if (!result.success) {
    throw new Error(result.error.issues.map((issue) => issue.message).join(', '));
  }
}
