import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import Fastify, { FastifyInstance } from 'fastify';
import multipart from '@fastify/multipart';
import fs from 'fs';
import path from 'path';
import errorHandlerPlugin from '../../../plugins/error-handler.plugin.js';
import { ajvOptions as productionAjv } from '../../../plugins/ajv-options.js';
import {
  cleanupTempQueryInputSchema,
  cleanupTempQuerySchema,
  contentLengthHeaderSchema,
  fileUploadMetaSchema,
  fileSessionIdParamSchema,
  fileStorageMetaSchema,
  MAX_FILE_SIZE,
} from '../../../schemas/file.schema.js';

/**
 * 文件接口的入参校验：
 * - multipart 的 filename / mimetype / 真实字节数走 schema：
 *   /api/files/upload（管理员，公开托管）用带扩展名黑名单的 fileUploadMetaSchema；
 *   upload-temp / upload-session（普通用户）用只做结构校验的 fileStorageMetaSchema
 * - cleanup-temp 的 hours、session/:sessionId 的 uuid 走 schema
 * 路由级测试的 Fastify 实例必须带生产同款 Ajv 配置。
 */

const mockFindById = vi.hoisted(() => vi.fn());
vi.mock('../../../models/session/index.js', () => ({
  SessionModel: { findById: mockFindById },
}));

async function buildApp(fileSizeLimit = MAX_FILE_SIZE): Promise<FastifyInstance> {
  const app = Fastify({ logger: false, ajv: productionAjv });
  await app.register(multipart, { limits: { fileSize: fileSizeLimit, files: 5, fields: 20 } });
  await app.register(errorHandlerPlugin);
  // 认证钩子不在被测范围内：全部放行
  for (const hook of ['verifyJWT', 'verifyAdmin', 'verifyJWTOrApiKey']) {
    app.decorate(hook, async () => {});
  }
  app.decorateRequest('user', undefined as unknown as Record<string, unknown>);
  app.addHook('onRequest', async (request) => {
    request.user = { id: 1, role: 'admin' };
  });
  const fileRoutes = (await import('../../../routes/file.routes.js')).default;
  await app.register(fileRoutes);
  await app.ready();
  return app;
}

/** 手工拼 multipart/form-data，这样可以精确控制 filename（包括空文件名） */
function multipartPayload(fields: Record<string, string>, filename: string | undefined, content: string) {
  const boundary = '----zodfiles' + Date.now();
  const parts: string[] = [];
  for (const [name, value] of Object.entries(fields)) {
    parts.push(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${value}\r\n`);
  }
  if (filename !== undefined) {
    parts.push(
      `--${boundary}\r\nContent-Disposition: form-data; name="file"; filename="${filename}"\r\n` +
        `Content-Type: application/octet-stream\r\n\r\n${content}\r\n`
    );
  }
  parts.push(`--${boundary}--\r\n`);
  return {
    payload: Buffer.from(parts.join('')),
    headers: { 'content-type': `multipart/form-data; boundary=${boundary}` },
  };
}

const GOOD_UUID = '3f2504e0-4f89-41d3-9a0c-0305e82c3301';

describe('file.schema - schema 直测', () => {
  it('content-length 只接受非负整数字符串', () => {
    expect(contentLengthHeaderSchema.safeParse('0').success).toBe(true);
    expect(contentLengthHeaderSchema.safeParse('12345').success).toBe(true);
    for (const bad of ['-1', '1.5', 'abc', '1e9', '', '１２']) {
      expect(contentLengthHeaderSchema.safeParse(bad).success).toBe(false);
    }
  });

  it('fileUploadMetaSchema：空文件名 / 超长文件名 / 超长 mimetype 都拒绝', () => {
    expect(fileUploadMetaSchema.safeParse({ filename: '', mimetype: 'text/plain', size: 1 }).success).toBe(false);
    expect(fileUploadMetaSchema.safeParse({ filename: 'a'.repeat(256), mimetype: 'text/plain', size: 1 }).success).toBe(
      false
    );
    expect(fileUploadMetaSchema.safeParse({ filename: 'a.txt', mimetype: 'a'.repeat(256), size: 1 }).success).toBe(
      false
    );
    expect(fileUploadMetaSchema.safeParse({ filename: 'a'.repeat(255), mimetype: 'text/plain', size: 1 }).success).toBe(
      true
    );
  });

  it('fileStorageMetaSchema：不拦扩展名，但空名 / 超长名 / 超长 mimetype 仍然拒绝', () => {
    for (const filename of ['script.sh', 'a.php', 'tool.exe']) {
      expect(fileStorageMetaSchema.safeParse({ filename, mimetype: 'text/plain', size: 1 }).success, filename).toBe(
        true
      );
      // 同一个文件名在管理员专用的 upload 上仍然被拦
      expect(fileUploadMetaSchema.safeParse({ filename, mimetype: 'text/plain', size: 1 }).success, filename).toBe(
        false
      );
    }
    expect(fileStorageMetaSchema.safeParse({ filename: '', mimetype: 'text/plain', size: 1 }).success).toBe(false);
    expect(
      fileStorageMetaSchema.safeParse({ filename: 'a'.repeat(256), mimetype: 'text/plain', size: 1 }).success
    ).toBe(false);
    expect(fileStorageMetaSchema.safeParse({ filename: 'a.txt', mimetype: 'a'.repeat(256), size: 1 }).success).toBe(
      false
    );
  });

  it('fileUploadMetaSchema：大小以真实字节数为准，0 合法，超过 100MB 拒绝并保留文案', () => {
    expect(fileUploadMetaSchema.safeParse({ filename: 'a.txt', mimetype: 'text/plain', size: 0 }).success).toBe(true);
    const atLimit = fileUploadMetaSchema.safeParse({ filename: 'a.txt', mimetype: 'text/plain', size: MAX_FILE_SIZE });
    expect(atLimit.success).toBe(true);
    const over = fileUploadMetaSchema.safeParse({
      filename: 'a.txt',
      mimetype: 'text/plain',
      size: MAX_FILE_SIZE + 1,
    });
    expect(over.success).toBe(false);
    expect(over.error?.issues[0].message).toBe('文件大小超过限制 (100MB)');
    for (const bad of [-1, 1.5, NaN, Infinity]) {
      expect(fileUploadMetaSchema.safeParse({ filename: 'a.txt', mimetype: 'text/plain', size: bad }).success).toBe(
        false
      );
    }
  });

  it('fileSessionIdParamSchema 只接受 uuid', () => {
    expect(fileSessionIdParamSchema.safeParse({ sessionId: GOOD_UUID }).success).toBe(true);
    for (const bad of ['abc', '../../etc', '', '3f2504e0-4f89-41d3-9a0c-0305e82c330']) {
      expect(fileSessionIdParamSchema.safeParse({ sessionId: bad }).success).toBe(false);
    }
  });

  it('hours：整数 1..720，未传或空串取 24', () => {
    expect(cleanupTempQuerySchema.parse({}).hours).toBe(24);
    expect(cleanupTempQuerySchema.parse({ hours: '' }).hours).toBe(24);
    expect(cleanupTempQuerySchema.parse({ hours: '1' }).hours).toBe(1);
    expect(cleanupTempQuerySchema.parse({ hours: '720' }).hours).toBe(720);
    for (const bad of ['0', '-1', 'abc', '721', '999', '1.5', '1e3']) {
      expect(cleanupTempQuerySchema.safeParse({ hours: bad }).success).toBe(false);
    }
    expect(cleanupTempQueryInputSchema.safeParse({ hours: '720' }).success).toBe(true);
    expect(cleanupTempQueryInputSchema.safeParse({ hours: '0' }).success).toBe(false);
  });
});

describe('file.routes - 路由级（app.inject）', () => {
  let app: FastifyInstance;
  const createdFiles: string[] = [];

  beforeEach(async () => {
    vi.clearAllMocks();
    app = await buildApp();
  });

  afterEach(async () => {
    await app.close();
    for (const file of createdFiles.splice(0)) {
      fs.rmSync(file, { force: true });
    }
  });

  describe('POST /api/files/upload', () => {
    it('已知坏样本：没有文件 → 400 没有上传文件', async () => {
      const { payload, headers } = multipartPayload({ note: 'x' }, undefined, '');
      const res = await app.inject({ method: 'POST', url: '/api/files/upload', payload, headers });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('没有上传文件');
    });

    it('已知坏样本：空文件名 → 400', async () => {
      const { payload, headers } = multipartPayload({}, '', 'hello');
      const res = await app.inject({ method: 'POST', url: '/api/files/upload', payload, headers });
      expect(res.statusCode).toBe(400);
      expect(['没有上传文件', '文件名不能为空']).toContain(res.json().error);
    });

    it('已知坏样本：危险扩展名 → 400，文案保持', async () => {
      const { payload, headers } = multipartPayload({}, 'malware.EXE', 'MZ');
      const res = await app.inject({ method: 'POST', url: '/api/files/upload', payload, headers });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('不允许上传 .exe 类型的文件');
    });

    it('合法文件 → 200，size 是真实落盘字节数', async () => {
      const { payload, headers } = multipartPayload({}, 'photo.jpg', '0123456789');
      const res = await app.inject({ method: 'POST', url: '/api/files/upload', payload, headers });
      expect(res.statusCode).toBe(200);
      const data = res.json().data;
      expect(data.size).toBe(10);
      expect(data.mimetype).toBe('application/octet-stream');
      createdFiles.push(path.join(process.cwd(), 'data', 'uploads', data.savedFilename));
    });

    it('已知坏样本：真实字节数超过 multipart 上限 → 400，而不是 500', async () => {
      const smallApp = await buildApp(1024);
      try {
        const { payload, headers } = multipartPayload({}, 'big.bin', 'x'.repeat(5000));
        const res = await smallApp.inject({ method: 'POST', url: '/api/files/upload', payload, headers });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe('文件大小超过限制 (100MB)');
      } finally {
        await smallApp.close();
      }
    });
  });

  describe('POST /api/files/upload-temp', () => {
    // 这个接口是把用户自己的文件喂给网页的文件输入框，任何类型都可能是正常输入，不拦扩展名
    it('任意扩展名都收（script.sh → 200），与加校验前一致', async () => {
      const { payload, headers } = multipartPayload({}, 'script.sh', '#!/bin/sh');
      const res = await app.inject({ method: 'POST', url: '/api/files/upload-temp', payload, headers });
      expect(res.statusCode).toBe(200);
      createdFiles.push(res.json().data.filepath);
    });

    it('已知坏样本：空文件名 → 400', async () => {
      const { payload, headers } = multipartPayload({}, '', 'hello');
      const res = await app.inject({ method: 'POST', url: '/api/files/upload-temp', payload, headers });
      expect(res.statusCode).toBe(400);
    });

    it('真实字节数超过上限 → 400', async () => {
      const smallApp = await buildApp(1024);
      try {
        const { payload, headers } = multipartPayload({}, 'big.tmp', 'y'.repeat(5000));
        const res = await smallApp.inject({ method: 'POST', url: '/api/files/upload-temp', payload, headers });
        expect(res.statusCode).toBe(400);
        expect(res.json().error).toBe('文件大小超过限制 (100MB)');
      } finally {
        await smallApp.close();
      }
    });

    it('合法文件 → 200', async () => {
      const { payload, headers } = multipartPayload({}, 'note.txt', 'hello');
      const res = await app.inject({ method: 'POST', url: '/api/files/upload-temp', payload, headers });
      expect(res.statusCode).toBe(200);
      expect(res.json().data.size).toBe(5);
      createdFiles.push(res.json().data.filepath);
    });
  });

  describe('POST /api/files/cleanup-temp', () => {
    it('已知坏样本：hours 为 0 / 负数 / NaN → 400（以前是 500 或负数时间窗）', async () => {
      for (const hours of ['0', '-1', 'abc', '721', '1.5']) {
        const res = await app.inject({ method: 'POST', url: `/api/files/cleanup-temp?hours=${hours}` });
        expect(res.statusCode, hours).toBe(400);
        expect(res.statusCode, hours).not.toBe(500);
      }
    });

    // 合法 hours 会真的去删 data/temp 下的过期文件，路由级不跑；取值范围见上面的 schema 直测
  });

  describe('GET /api/files/session/:sessionId', () => {
    it('已知坏样本：非 uuid（路径遍历）→ 400，文案保持', async () => {
      const res = await app.inject({ method: 'GET', url: '/api/files/session/..%2F..%2Fetc' });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('无效的会话ID格式');
    });

    it('合法 uuid 但会话不存在 → 404（原行为）', async () => {
      mockFindById.mockResolvedValue(null);
      const res = await app.inject({ method: 'GET', url: `/api/files/session/${GOOD_UUID}` });
      expect(res.statusCode).toBe(404);
    });
  });

  describe('POST /api/files/upload-session', () => {
    it('已知坏样本：sessionId 不是 uuid → 400', async () => {
      const { payload, headers } = multipartPayload({ sessionId: '../nope' }, 'a.txt', 'hi');
      const res = await app.inject({ method: 'POST', url: '/api/files/upload-session', payload, headers });
      expect(res.statusCode).toBe(400);
      expect(mockFindById).not.toHaveBeenCalled();
    });

    // 不拦扩展名（原因见 file.schema.ts 的 fileStorageMetaSchema）：校验通过后会话不存在，走原来的 404
    it('任意扩展名都进入会话查询（a.php → 404，不是 400）', async () => {
      mockFindById.mockResolvedValue(null);
      const { payload, headers } = multipartPayload({ sessionId: GOOD_UUID }, 'a.php', '<?php');
      const res = await app.inject({ method: 'POST', url: '/api/files/upload-session', payload, headers });
      expect(res.statusCode).toBe(404);
      expect(mockFindById).toHaveBeenCalledWith(GOOD_UUID);
    });

    it('缺少 sessionId → 400 缺少 sessionId（原行为）', async () => {
      const { payload, headers } = multipartPayload({}, 'a.txt', 'hi');
      const res = await app.inject({ method: 'POST', url: '/api/files/upload-session', payload, headers });
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toBe('缺少 sessionId');
    });

    it('合法 uuid → 进入会话查询；会话不存在回 404', async () => {
      mockFindById.mockResolvedValue(null);
      const { payload, headers } = multipartPayload({ sessionId: GOOD_UUID }, 'a.txt', 'hi');
      const res = await app.inject({ method: 'POST', url: '/api/files/upload-session', payload, headers });
      expect(mockFindById).toHaveBeenCalledWith(GOOD_UUID);
      expect(res.statusCode).toBe(404);
    });
  });
});
