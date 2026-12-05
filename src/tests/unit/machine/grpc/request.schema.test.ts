import { describe, it, expect } from 'vitest';
import * as protoLoader from '@grpc/proto-loader';
import { fileURLToPath } from 'url';
import path from 'path';
import {
  closeBrowserRequestSchema,
  transferFileRequestSchema,
  downloadAndInjectFileRequestSchema,
  createInjectFileRequestSchema,
  managerMessageSchema,
  MAX_UPLOAD_BYTES,
} from '@machine/grpc/request.schema.js';

/**
 * machine 侧 gRPC 入参 schema。输入走一遍真实的 proto 序列化 / 反序列化，
 * 保证测到的字段类型和线上一致（int64 → 字符串、缺省字段带默认值）。
 */
const protoPath = fileURLToPath(new URL('../../../../shared/protos/machine_service.proto', import.meta.url));
const definition = protoLoader.loadSync(protoPath, {
  keepCase: true,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true,
});

function overTheWire(messageName: string, value: Record<string, unknown>): unknown {
  const MessageType = definition[messageName] as protoLoader.MessageDefinition<Record<string, unknown>>;
  return MessageType.deserialize(Buffer.from(MessageType.serialize(value)), MessageType);
}

const SESSION_ID = '6f1c1a2e-3b4d-4c5e-8f90-a1b2c3d4e5f6';

describe('machine 侧 gRPC schema —— CloseBrowser', () => {
  it('合法请求通过', () => {
    const result = closeBrowserRequestSchema.safeParse(
      overTheWire('machine.CloseBrowserRequest', { session_id: SESSION_ID })
    );
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.session_id).toBe(SESSION_ID);
  });

  it.each(['', '../../etc/passwd', 'a b', 'a/b', 'x'.repeat(129), 123, null])(
    '非法 session_id %p 被拒',
    (session_id) => {
      expect(closeBrowserRequestSchema.safeParse({ session_id }).success).toBe(false);
    }
  );

  it('request 为 null 被拒', () => {
    expect(closeBrowserRequestSchema.safeParse(null).success).toBe(false);
  });
});

describe('machine 侧 gRPC schema —— TransferFile', () => {
  it('合法请求通过，data 保持 Buffer', () => {
    const wire = overTheWire('machine.TransferFileRequest', {
      session_id: SESSION_ID,
      filename: 'report.pdf',
      data: Buffer.from('hello'),
    });
    const result = transferFileRequestSchema.safeParse(wire);
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.session_id).toBe(SESSION_ID);
      expect(result.data.filename).toBe('report.pdf');
      expect(Buffer.isBuffer(result.data.data)).toBe(true);
      expect(result.data.data.toString()).toBe('hello');
    }
  });

  it('filename 只取 basename（挡掉路径穿越）', () => {
    const result = transferFileRequestSchema.safeParse({
      session_id: SESSION_ID,
      filename: '../../../../etc/cron.d/evil',
      data: Buffer.from('x'),
    });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.filename).toBe('evil');
  });

  it.each([
    ['文件名超长', { filename: `${'a'.repeat(256)}.txt` }],
    ['session_id 非法', { session_id: '../x' }],
    ['data 不是二进制', { data: '不是二进制' }],
    ['data 是普通对象', { data: { length: 3 } }],
  ])('非法请求（%s）被拒', (_label, override) => {
    const result = transferFileRequestSchema.safeParse({
      session_id: SESSION_ID,
      filename: 'a.txt',
      data: Buffer.from('x'),
      ...override,
    });
    expect(result.success).toBe(false);
  });

  it('空文件（0 字节）合法', () => {
    expect(
      transferFileRequestSchema.safeParse({ session_id: SESSION_ID, filename: 'a.txt', data: Buffer.alloc(0) }).success
    ).toBe(true);
  });

  it('恰好 100MB 合法，超过 100MB 被拒', () => {
    const huge = Buffer.alloc(MAX_UPLOAD_BYTES + 1);
    expect(
      transferFileRequestSchema.safeParse({ session_id: SESSION_ID, filename: 'big.bin', data: huge }).success
    ).toBe(false);

    // 不真的分配 100MB：用长度恰好等于上限的 Uint8Array 视图来验证边界
    const edge = huge.subarray(0, MAX_UPLOAD_BYTES);
    expect(
      transferFileRequestSchema.safeParse({ session_id: SESSION_ID, filename: 'big.bin', data: edge }).success
    ).toBe(true);
  }, 30000);
});

describe('machine 侧 gRPC schema —— DownloadAndInjectFile', () => {
  const valid = {
    session_id: SESSION_ID,
    url: 'https://example.com/file.zip',
    selector: '#file-input',
    frame_selector: 'iframe#editor',
    filename: 'custom.zip',
    download_timeout: 5000,
  };

  it('合法请求通过，download_timeout（int64）从字符串变回数字', () => {
    const result = downloadAndInjectFileRequestSchema.safeParse(
      overTheWire('machine.DownloadAndInjectFileRequest', valid)
    );
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data).toEqual({
        session_id: SESSION_ID,
        url: 'https://example.com/file.zip',
        selector: '#file-input',
        frame_selector: 'iframe#editor',
        filename: 'custom.zip',
        download_timeout: 5000,
      });
    }
  });

  it('没传的可选字段（proto 默认值）归一成 undefined / 0', () => {
    const result = downloadAndInjectFileRequestSchema.safeParse(
      overTheWire('machine.DownloadAndInjectFileRequest', {
        session_id: SESSION_ID,
        url: 'http://example.com/f',
        selector: '#a',
      })
    );
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.frame_selector).toBeUndefined();
      expect(result.data.filename).toBeUndefined();
      expect(result.data.download_timeout).toBe(0);
    }
  });

  it('download_timeout 边界：1000 和 600000 合法', () => {
    for (const download_timeout of [1000, 600000]) {
      expect(
        downloadAndInjectFileRequestSchema.safeParse({ ...valid, download_timeout: String(download_timeout) }).success
      ).toBe(true);
    }
  });

  it.each([
    ['负数', -1],
    ['999', 999],
    ['600001', 600001],
    ['小数', 1500.5],
    ['非数字', 'abc'],
    ['空串', ''],
  ])('非法 download_timeout（%s）被拒', (_label, download_timeout) => {
    expect(downloadAndInjectFileRequestSchema.safeParse({ ...valid, download_timeout }).success).toBe(false);
  });

  it.each([
    ['空串', ''],
    ['ftp 协议', 'ftp://example.com/f'],
    ['file 协议', 'file:///etc/passwd'],
    ['javascript 协议', 'javascript:alert(1)'],
    ['没有协议', 'example.com/f'],
    ['gopher 协议', 'gopher://example.com/'],
    ['不是字符串', 123],
    ['超长', `https://example.com/${'a'.repeat(2048)}`],
  ])('非法 url（%s）被拒', (_label, url) => {
    expect(downloadAndInjectFileRequestSchema.safeParse({ ...valid, url }).success).toBe(false);
  });

  it('selector 超过 2048 被拒', () => {
    expect(downloadAndInjectFileRequestSchema.safeParse({ ...valid, selector: 'a'.repeat(2049) }).success).toBe(false);
    expect(downloadAndInjectFileRequestSchema.safeParse({ ...valid, selector: 'a'.repeat(2048) }).success).toBe(true);
    expect(downloadAndInjectFileRequestSchema.safeParse({ ...valid, frame_selector: 'a'.repeat(2049) }).success).toBe(
      false
    );
  });

  it('filename 取 basename，带分隔符 / 控制字符 / 超长被拒', () => {
    expect(downloadAndInjectFileRequestSchema.safeParse({ ...valid, filename: '..\\..\\evil.sh' }).success).toBe(false);
    expect(downloadAndInjectFileRequestSchema.safeParse({ ...valid, filename: 'evil\u0000.sh' }).success).toBe(false);
    expect(downloadAndInjectFileRequestSchema.safeParse({ ...valid, filename: `${'a'.repeat(256)}.zip` }).success).toBe(
      false
    );
    // 正常的路径写法只留文件名
    const result = downloadAndInjectFileRequestSchema.safeParse({ ...valid, filename: '/home/me/report.pdf' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.filename).toBe('report.pdf');
  });
});

describe('machine 侧 gRPC schema —— InjectFile', () => {
  const ROOT = '/data/playwright/temp';
  const schema = createInjectFileRequestSchema([ROOT]);
  const valid = {
    session_id: SESSION_ID,
    machine_file_path: '/data/playwright/temp/sess-1/report.pdf',
    selector: '#file-input',
  };

  it('合法请求通过，路径归一成解析后的绝对路径', () => {
    const result = schema.safeParse(overTheWire('machine.InjectFileRequest', valid));
    expect(result.success).toBe(true);
    if (result.success) {
      expect(result.data.machine_file_path).toBe('/data/playwright/temp/sess-1/report.pdf');
      expect(result.data.frame_selector).toBeUndefined();
    }
  });

  it('临时目录内部带 .. 的路径解析后仍在目录内：合法', () => {
    const result = schema.safeParse({ ...valid, machine_file_path: '/data/playwright/temp/sess-1/../sess-2/a.txt' });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data.machine_file_path).toBe('/data/playwright/temp/sess-2/a.txt');
  });

  it('允许同时给多个根目录（配置目录 + fileService 的默认落盘目录）', () => {
    const multi = createInjectFileRequestSchema([ROOT, path.resolve('data', 'temp')]);
    const insideFirst = multi.safeParse({ ...valid, machine_file_path: `${ROOT}/sess-1/a.txt` });
    const insideSecond = multi.safeParse({ ...valid, machine_file_path: 'data/temp/sess-2/b.txt' });
    expect(insideFirst.success).toBe(true);
    expect(insideSecond.success).toBe(true);
    if (insideSecond.success) {
      expect(insideSecond.data.machine_file_path).toBe(path.resolve('data', 'temp', 'sess-2', 'b.txt'));
    }
  });

  it.each([
    ['越出到上级目录', '/data/playwright/temp/../secrets/cookies.json'],
    ['系统文件', '/etc/passwd'],
    ['同前缀的兄弟目录', '/data/playwright/temp-evil/a.txt'],
    ['空串', ''],
    ['不是字符串', 123],
    ['超长', `/${'a'.repeat(1025)}`],
  ])('非法 machine_file_path（%s）被拒', (_label, machine_file_path) => {
    expect(schema.safeParse({ ...valid, machine_file_path }).success).toBe(false);
  });

  it('selector / frame_selector / session_id 同样校验', () => {
    expect(schema.safeParse({ ...valid, selector: 'a'.repeat(2049) }).success).toBe(false);
    expect(schema.safeParse({ ...valid, frame_selector: 'a'.repeat(2049) }).success).toBe(false);
    expect(schema.safeParse({ ...valid, session_id: '../x' }).success).toBe(false);
  });
});

describe('machine 侧 gRPC schema —— manager 流消息', () => {
  // 已知坏样本：close_browser 带路径穿越的 session_id
  it('close_browser 的 session_id 非法被拒', () => {
    const result = managerMessageSchema.safeParse(
      overTheWire('machine.ManagerMessage', { close_browser: { session_id: '../../etc/passwd' } })
    );
    expect(result.success).toBe(false);
  });

  it('合法的 close_browser / heartbeat_request / restart 通过', () => {
    const closeResult = managerMessageSchema.safeParse(
      overTheWire('machine.ManagerMessage', { close_browser: { session_id: SESSION_ID } })
    );
    expect(closeResult.success).toBe(true);
    if (closeResult.success) expect(closeResult.data.close_browser?.session_id).toBe(SESSION_ID);

    const heartbeatResult = managerMessageSchema.safeParse(
      overTheWire('machine.ManagerMessage', { heartbeat_request: { timestamp: 1700000000000 } })
    );
    expect(heartbeatResult.success).toBe(true);

    const restartResult = managerMessageSchema.safeParse(
      overTheWire('machine.ManagerMessage', { restart: { timestamp: 1700000000000 } })
    );
    expect(restartResult.success).toBe(true);
  });

  it.each([
    ['heartbeat_request 的 timestamp 不是数字', { heartbeat_request: { timestamp: 'abc' } }],
    ['restart 的 timestamp 不是数字', { restart: { timestamp: 'abc' } }],
    ['close_browser 不是对象', { close_browser: 'session-1' }],
    ['shutdown 不是对象', { shutdown: true }],
    ['request_screenshot 的 session_id 非法', { request_screenshot: { session_id: '../x' } }],
    ['error 不是对象', { error: 'oops' }],
  ])('非法消息（%s）被拒', (_label, message) => {
    expect(managerMessageSchema.safeParse(message).success).toBe(false);
  });

  it('不是对象 / 带未知分支的消息', () => {
    expect(managerMessageSchema.safeParse(null).success).toBe(false);
    expect(managerMessageSchema.safeParse('ping').success).toBe(false);
    // 未知字段不报错（旧版 manager 多带字段时不至于把流打死），但校验后的数据里不会带上它
    const result = managerMessageSchema.safeParse({ heartbeat_request: { timestamp: 1 }, something_new: { a: 1 } });
    expect(result.success).toBe(true);
    if (result.success) expect(result.data).not.toHaveProperty('something_new');
  });
});
