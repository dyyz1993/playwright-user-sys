import { FastifyRequest, FastifyReply } from 'fastify';
import { ZodError } from 'zod';
import { sendSuccess, sendError, getSafeErrorMessage } from '../utils/response.js';
import { formatZodIssues } from '@shared/utils/validation.js';
import { SessionModel } from '../models/session/index.js';
import { logger } from '@shared/utils/logger.js';
import { validateFileUpload } from '../utils/file-validation.js';
import {
  cleanupTempQuerySchema,
  contentLengthHeaderSchema,
  MAX_FILE_SIZE,
  fileSessionIdParamSchema,
  fileStorageMetaSchema,
  type CleanupTempQuery,
} from '../schemas/file.schema.js';
import fs from 'fs';
import { pipeline } from 'stream/promises';
import path from 'path';

const FILE_TOO_LARGE_MESSAGE = `文件大小超过限制 (${MAX_FILE_SIZE / 1024 / 1024}MB)`;

/** multipart 插件在文件超过 limits.fileSize 时抛的错误码 */
const FILE_TOO_LARGE_CODE = 'FST_REQ_FILE_TOO_LARGE';

/** handler 里的 schema.parse() 失败：统一回 400，不要落成 500；不是 ZodError 返回 null */
function sendZodError(reply: FastifyReply, error: unknown): FastifyReply | null {
  if (error instanceof ZodError) {
    return sendError(reply, '无效的请求数据: ' + formatZodIssues(error), 400);
  }
  return null;
}

/** multipart 插件在文件流上抛的"超过大小上限"也回 400，而不是 500 */
function sendFileTooLarge(reply: FastifyReply, error: unknown): FastifyReply | null {
  if (typeof error === 'object' && error !== null && 'code' in error && error.code === FILE_TOO_LARGE_CODE) {
    return sendError(reply, FILE_TOO_LARGE_MESSAGE, 400);
  }
  return null;
}

/** 兜底的 500：记日志并回固定文案 */
function send500(request: FastifyRequest, reply: FastifyReply, error: unknown, message: string): FastifyReply {
  request.log.error({ err: error }, message);
  return sendError(reply, message, 500);
}

/** 校验 Content-Length 头的格式（大小不以它为准，见 contentLengthHeaderSchema 的说明） */
function isContentLengthValid(request: FastifyRequest): boolean {
  const header = request.headers['content-length'];
  if (header === undefined) return true;
  return contentLengthHeaderSchema.safeParse(header).success;
}

/**
 * 校验 multipart 的文件名和 mimetype（空名 / 超长），失败时返回给客户端的文案。
 *
 * withExtensionPolicy 只给管理员专用的 /api/files/upload 用（文件会公开托管在 /uploads/，沿用危险扩展名黑名单）。
 * upload-temp / upload-session 不传：它们是把用户自己的文件喂给网页的文件输入框，
 * 任何类型都可能是正常输入（比如给站点传一个 .py 测上传功能），而且这两个接口加校验前本来就不拦。
 */
function validateMultipartFilename(
  file: { filename: string; mimetype: string },
  withExtensionPolicy = false
): string | null {
  try {
    if (withExtensionPolicy) {
      validateFileUpload(file.filename, file.mimetype, 0);
    } else {
      fileStorageMetaSchema.parse({ filename: file.filename, mimetype: file.mimetype, size: 0 });
    }
    return null;
  } catch (validationError: unknown) {
    return validationError instanceof Error ? validationError.message : '文件验证失败';
  }
}

/** 写盘后发现文件被 multipart 截断：删掉残片并回 400 */
async function rejectTruncatedFile(filePath: string, reply: FastifyReply) {
  await fs.promises.unlink(filePath).catch((err: Error) => {
    logger.warn('删除超限文件残片失败', { filePath, error: err.message });
  });
  return sendError(reply, FILE_TOO_LARGE_MESSAGE, 400);
}

// 确保上传目录存在
const uploadDir = path.join(process.cwd(), 'data', 'uploads');
if (!fs.existsSync(uploadDir)) {
  fs.mkdirSync(uploadDir, { recursive: true });
}

// 临时文件目录（用于CDP文件上传）
const tempDir = path.join(process.cwd(), 'data', 'temp');
if (!fs.existsSync(tempDir)) {
  fs.mkdirSync(tempDir, { recursive: true });
}

/**
 * 上传文件
 */
export async function uploadFile(request: FastifyRequest, reply: FastifyReply) {
  try {
    if (!request.user || request.user.role !== 'admin') {
      return sendError(reply, '需要管理员权限', 403);
    }

    if (!isContentLengthValid(request)) {
      return sendError(reply, 'Content-Length 格式无效', 400);
    }

    const file = await request.file();

    if (!file) {
      return sendError(reply, '没有上传文件', 400);
    }

    // 文件名 / 扩展名在落盘前校验；大小以真实字节数为准，落盘后再查
    const filenameError = validateMultipartFilename(file, true);
    if (filenameError) {
      // 不消费文件流的话请求体会挂着，主动排空
      file.file.resume();
      return sendError(reply, filenameError, 400);
    }

    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const fileName = uniqueSuffix + '-' + path.basename(file.filename);
    const filePath = path.join(uploadDir, fileName);

    await pipeline(file.file, fs.createWriteStream(filePath));

    // truncated 为 true 表示真实字节数超过了 multipart 的 fileSize 上限，多出来的部分已被丢弃
    if (file.file.truncated) {
      return rejectTruncatedFile(filePath, reply);
    }

    const fileUrl = `/uploads/${fileName}`;

    cleanupExpiredUploads().catch((err) => logger.warn('后台清理过期文件失败', { error: err.message }));

    return sendSuccess(
      reply,
      {
        filename: file.filename,
        savedFilename: fileName,
        url: fileUrl,
        mimetype: file.mimetype,
        size: file.file.bytesRead,
      },
      '文件上传成功'
    );
  } catch (error: unknown) {
    return (
      sendZodError(reply, error) ?? sendFileTooLarge(reply, error) ?? send500(request, reply, error, '文件上传失败')
    );
  }
}

/**
 * 为CDP上传临时文件
 */
export async function uploadTempFile(request: FastifyRequest, reply: FastifyReply) {
  try {
    // 验证用户权限（这里可以是任何已认证用户）
    if (!request.user) {
      return sendError(reply, '需要认证', 401);
    }

    // 获取上传的文件
    const file = await request.file();

    if (!file) {
      return sendError(reply, '没有上传文件', 400);
    }

    // 此前完全没有校验：现在只拦空名 / 超长名，不拦扩展名（原因见 validateMultipartFilename）
    const filenameError = validateMultipartFilename(file);
    if (filenameError) {
      file.file.resume();
      return sendError(reply, filenameError, 400);
    }

    const uniqueSuffix = Date.now() + '-' + Math.round(Math.random() * 1e9);
    const fileName = uniqueSuffix + '-' + path.basename(file.filename);
    const filePath = path.join(tempDir, fileName);

    // 保存文件
    await pipeline(file.file, fs.createWriteStream(filePath));

    if (file.file.truncated) {
      return rejectTruncatedFile(filePath, reply);
    }

    // 返回文件信息
    const fileUrl = `/temp/${fileName}`;

    return sendSuccess(
      reply,
      {
        filename: file.filename,
        savedFilename: fileName,
        url: fileUrl,
        filepath: filePath, // 返回文件在服务器上的绝对路径，供CDP使用
        mimetype: file.mimetype,
        size: file.file.bytesRead,
      },
      '临时文件上传成功'
    );
  } catch (error: unknown) {
    return (
      sendZodError(reply, error) ?? sendFileTooLarge(reply, error) ?? send500(request, reply, error, '临时文件上传失败')
    );
  }
}

/**
 * 获取已上传的文件列表
 */
export async function getFileList(request: FastifyRequest, reply: FastifyReply) {
  try {
    // 检查是否是管理员
    if (!request.user || request.user.role !== 'admin') {
      return sendError(reply, '需要管理员权限', 403);
    }

    // 读取上传目录中的文件
    const files = await fs.promises.readdir(uploadDir);

    const fileList = await Promise.all(
      files.map(async (filename) => {
        const filePath = path.join(uploadDir, filename);
        const stat = await fs.promises.stat(filePath);
        return { filename, url: `/uploads/${filename}`, size: stat.size, uploadedAt: stat.mtime };
      })
    );

    return sendSuccess(reply, fileList);
  } catch (error: unknown) {
    request.log.error({ err: error }, '获取文件列表失败');
    return sendError(reply, '获取文件列表失败', 500);
  }
}

/**
 * 清理临时文件
 */
export async function cleanupTempFiles(request: FastifyRequest, reply: FastifyReply) {
  try {
    if (!request.user) {
      return sendError(reply, '需要认证', 401);
    }

    const { hours }: CleanupTempQuery = cleanupTempQuerySchema.parse(request.query);
    const cutoffTime = Date.now() - hours * 60 * 60 * 1000;

    let deletedCount = 0;

    // 读取临时目录中的文件
    if (fs.existsSync(tempDir)) {
      const files = await fs.promises.readdir(tempDir);
      for (const filename of files) {
        const filePath = path.join(tempDir, filename);
        const stat = await fs.promises.stat(filePath);
        if (stat.ctime.getTime() < cutoffTime) {
          await fs.promises.unlink(filePath);
          deletedCount++;
        }
      }
    }

    return sendSuccess(
      reply,
      {
        deletedCount,
        message: `已清理 ${deletedCount} 个临时文件`,
      },
      '临时文件清理完成'
    );
  } catch (error: unknown) {
    return sendZodError(reply, error) ?? send500(request, reply, error, '清理临时文件失败');
  }
}

export async function uploadFileForSession(request: FastifyRequest, reply: FastifyReply) {
  try {
    if (!request.user) {
      return sendError(reply, '需要认证', 401);
    }

    const data = await request.file();
    if (!data) {
      return sendError(reply, '没有上传文件', 400);
    }

    // 与 /api/files/upload 同一套文件名规则
    const filenameError = validateMultipartFilename(data);
    if (filenameError) {
      data.file.resume();
      return sendError(reply, filenameError, 400);
    }

    const chunks: Buffer[] = [];
    for await (const chunk of data.file) {
      chunks.push(chunk as Buffer);
    }
    const fileBuffer = Buffer.concat(chunks);

    // 以真实落盘的字节数为准（buffer 长度），不信任客户端自报的 content-length
    if (data.file.truncated) {
      return sendError(reply, FILE_TOO_LARGE_MESSAGE, 400);
    }

    // multipart 的 fields 要等文件流消费完才齐，所以放在读流之后取
    const sessionIdField = data.fields?.sessionId;
    let sessionId: string | undefined;
    if (Array.isArray(sessionIdField)) {
      sessionId = (sessionIdField[0] as { value: string })?.value;
    } else if (sessionIdField && typeof sessionIdField === 'object') {
      sessionId = (sessionIdField as { value: string }).value;
    } else if (typeof sessionIdField === 'string') {
      sessionId = sessionIdField;
    }
    if (!sessionId) {
      try {
        const url = new URL(request.url, `http://${request.headers.host || 'localhost'}`);
        sessionId = url.searchParams.get('sessionId') || undefined;
      } catch (urlParseError: unknown) {
        logger.debug('URL parsing failed while extracting sessionId', urlParseError);
      }
    }

    if (!sessionId) {
      return sendError(reply, '缺少 sessionId', 400);
    }

    sessionId = fileSessionIdParamSchema.parse({ sessionId }).sessionId;

    const session = await SessionModel.findById(sessionId);
    if (!session || session.user_id !== request.user.id) {
      return sendError(reply, '会话不存在或不属于该用户', 404);
    }
    if (!['connected', 'created', 'active'].includes(session.status)) {
      return sendError(reply, '会话不是活跃状态', 400);
    }

    if (fileBuffer.length > MAX_FILE_SIZE) {
      return sendError(reply, '文件大小超过限制 (100MB)', 400);
    }

    if (!session.machine_id) {
      return sendError(reply, '会话未关联机器', 400);
    }

    const { fileTransferService } = await import('../services/file-transfer.service.js');
    const result = await fileTransferService.transferToMachine(
      fileBuffer,
      data.filename,
      sessionId,
      session.machine_id
    );

    if (!result.success) {
      return sendError(reply, result.error || '文件传输失败', 500);
    }

    return sendSuccess(
      reply,
      {
        fileId: `${Date.now()}-${Math.random().toString(36).substring(2, 8)}`,
        sessionId,
        filename: data.filename,
        size: fileBuffer.length,
        machineFilePath: result.machineFilePath,
      },
      '文件上传成功'
    );
  } catch (error: unknown) {
    if (sendZodError(reply, error) || sendFileTooLarge(reply, error)) return reply;
    logger.error('文件上传失败:', error);
    return sendError(reply, getSafeErrorMessage(error) || '文件上传失败', 500);
  }
}

/**
 * 获取会话已上传的文件列表
 */
export async function getSessionFiles(request: FastifyRequest, reply: FastifyReply) {
  try {
    if (!request.user) {
      return sendError(reply, '需要认证', 401);
    }

    // sessionId 会被拼进磁盘路径：格式限制为 UUID，防止路径遍历
    const parsedParams = fileSessionIdParamSchema.safeParse(request.params);
    if (!parsedParams.success) {
      return sendError(reply, '无效的会话ID格式', 400);
    }
    const { sessionId } = parsedParams.data;

    const session = await SessionModel.findById(sessionId);
    if (!session || session.user_id !== request.user.id) {
      return sendError(reply, '会话不存在或不属于该用户', 404);
    }

    // 路径用查到的那条记录的 id 来拼，不用请求参数：两者相同，但这样能一眼看出（静态扫描也认得出）路径不依赖外部输入
    const sessionTempDir = path.join(tempDir, session.id);

    if (!fs.existsSync(sessionTempDir)) {
      return sendSuccess(reply, { files: [] });
    }

    const entries = await fs.promises.readdir(sessionTempDir, { withFileTypes: true });
    const files: Array<{ name: string; size: number; type: string; lastModified: string; machineFilePath: string }> =
      [];

    for (const entry of entries) {
      if (entry.isDirectory()) continue;

      const filePath = path.join(sessionTempDir, entry.name);
      try {
        const stat = await fs.promises.stat(filePath);
        if (!stat.isFile()) continue;

        const ext = path.extname(entry.name).toLowerCase();
        const isImage = ['.png', '.jpg', '.jpeg', '.gif', '.webp', '.bmp', '.svg'].includes(ext);

        files.push({
          name: entry.name,
          size: stat.size,
          type: isImage ? 'image' : 'file',
          lastModified: stat.mtime.toISOString(),
          machineFilePath: filePath,
        });
      } catch (e: unknown) {
        logger.debug('Failed to stat file in file list:', (e as Error)?.message);
      }
    }

    files.sort((a, b) => new Date(b.lastModified).getTime() - new Date(a.lastModified).getTime());

    return sendSuccess(reply, { files });
  } catch (error: unknown) {
    return sendZodError(reply, error) ?? send500(request, reply, error, '获取会话文件列表失败');
  }
}

export async function cleanupExpiredUploads(): Promise<void> {
  const maxAge = 7 * 24 * 60 * 60 * 1000;
  const cutoff = Date.now() - maxAge;

  try {
    const entries = fs.readdirSync(uploadDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isFile()) {
        const filePath = path.join(uploadDir, entry.name);
        const stat = fs.statSync(filePath);
        if (stat.mtimeMs < cutoff) {
          fs.unlinkSync(filePath);
        }
      }
    }
  } catch (error: unknown) {
    logger.debug('Failed to cleanup expired uploads', error);
  }
}

export default {
  uploadFile,
  uploadTempFile,
  getFileList,
  cleanupTempFiles,
  uploadFileForSession,
  getSessionFiles,
};
