import { z } from 'zod';

/** 单个文件的大小上限（与 multipart 插件的 limits.fileSize 一致） */
export const MAX_FILE_SIZE = 100 * 1024 * 1024; // 100MB

const DANGEROUS_EXTENSIONS = ['.exe', '.bat', '.cmd', '.sh', '.php', '.jsp', '.py', '.rb', '.pl', '.dll', '.so'];

/** 文件名长度上限：取常见文件系统的 255 字节上限，正常上传远用不到 */
export const MAX_FILENAME_LENGTH = 255;
/** mimetype 只是客户端自报的字符串，这里只防超长脏数据 */
export const MAX_MIMETYPE_LENGTH = 255;

const FILE_TOO_LARGE_MESSAGE = `文件大小超过限制 (${MAX_FILE_SIZE / 1024 / 1024}MB)`;

/** 取最后一个点之后的扩展名（小写）；没有扩展名返回空串 */
function extensionOf(filename: string): string {
  const lastDot = filename.lastIndexOf('.');
  return lastDot >= 0 ? filename.toLowerCase().substring(lastDot) : '';
}

/** 落盘用的文件名：非空、不超长。不带扩展名策略 */
const storageFilenameSchema = z
  .string()
  .min(1, '文件名不能为空')
  .max(MAX_FILENAME_LENGTH, `文件名不能超过 ${MAX_FILENAME_LENGTH} 个字符`);

/**
 * 管理员专用的 /api/files/upload 用：文件会被公开静态托管在 /uploads/，沿用原有的危险扩展名黑名单。
 * 面向普通用户的 upload-temp / upload-session 不走这条黑名单，见 fileStorageMetaSchema。
 */
export const fileFilenameSchema = storageFilenameSchema.superRefine((filename, ctx) => {
  const ext = extensionOf(filename);
  if (DANGEROUS_EXTENSIONS.includes(ext)) {
    ctx.addIssue({ code: z.ZodIssueCode.custom, message: `不允许上传 ${ext} 类型的文件` });
  }
});

export const fileMimetypeSchema = z.string().max(MAX_MIMETYPE_LENGTH, `文件类型不能超过 ${MAX_MIMETYPE_LENGTH} 个字符`);

export const fileSizeSchema = z
  .number({ invalid_type_error: '文件大小无效' })
  .int('文件大小无效')
  .nonnegative('文件大小无效')
  // 0 是合法的：流式上传时写入前拿不到真实字节数
  .max(MAX_FILE_SIZE, FILE_TOO_LARGE_MESSAGE);

/** 一次上传的元数据：文件名 / mimetype / 真实字节数（含扩展名黑名单，仅 /api/files/upload 用） */
export const fileUploadMetaSchema = z.object({
  filename: fileFilenameSchema,
  mimetype: fileMimetypeSchema,
  size: fileSizeSchema,
});

/**
 * upload-temp / upload-session 的元数据：只做结构校验。
 * 这两个接口的用途是把用户自己的文件喂给网页的文件输入框，任何类型都可能是正常输入
 * （比如给站点传一个 .py / .sh 测它的上传功能），文件也不会在服务端被执行——加扩展名黑名单只会误伤。
 */
export const fileStorageMetaSchema = z.object({
  filename: storageFilenameSchema,
  mimetype: fileMimetypeSchema,
  size: fileSizeSchema,
});

export type FileUploadMeta = z.infer<typeof fileUploadMetaSchema>;

/**
 * content-length 头只做格式校验：它可以被客户端伪造，不能拿来当文件大小。
 * 文件大小以 multipart 实际落盘的字节数（file.file.bytesRead / truncated）为准。
 */
export const contentLengthHeaderSchema = z.string().regex(/^\d{1,19}$/, 'Content-Length 必须是非负整数');

/** 临时文件清理的时间窗口上限：30 天 */
export const MAX_CLEANUP_HOURS = 720;

const HOURS_MESSAGE = `hours 必须是 1 到 ${MAX_CLEANUP_HOURS} 之间的整数`;

// 路由用（不带 transform，才能生成 JSON Schema）：空串视同未传
export const cleanupTempQueryInputSchema = z.object({
  hours: z
    .string()
    .regex(/^(?:[1-9]\d{0,2})?$/, HOURS_MESSAGE)
    .optional(),
});

/** handler 用：把 hours 转成数字，未传或空串时取 24 小时；超出 1..720 直接报错而不是夹紧 */
export const cleanupTempQuerySchema = z
  .object({
    hours: z.string().optional(),
  })
  .superRefine(({ hours }, ctx) => {
    // 空串 / 未传取默认值，不算错
    const inRange = hours !== undefined && hours !== '' && Number(hours) <= MAX_CLEANUP_HOURS;
    if (hours && (!inRange || !cleanupTempQueryInputSchema.safeParse({ hours }).success)) {
      ctx.addIssue({ code: z.ZodIssueCode.custom, path: ['hours'], message: HOURS_MESSAGE });
    }
  })
  .transform(({ hours }) => ({ hours: hours ? Number(hours) : 24 }));

export type CleanupTempQuery = z.infer<typeof cleanupTempQuerySchema>;

export const sessionIdSchema = z.string().uuid('sessionId 必须是 UUID 格式');

export const fileSessionIdParamSchema = z.object({ sessionId: sessionIdSchema });

export type FileSessionIdParam = z.infer<typeof fileSessionIdParamSchema>;
