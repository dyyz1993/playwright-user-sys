import { describe, it, expect } from 'vitest';
import { validateFileUpload } from '../../../utils/file-validation.js';

describe('validateFileUpload', () => {
  const MAX_SIZE = 100 * 1024 * 1024;

  it('should allow valid file within size limit', () => {
    expect(() => validateFileUpload('photo.jpg', 'image/jpeg', 1024)).not.toThrow();
  });

  it('should allow zero-size file', () => {
    expect(() => validateFileUpload('doc.pdf', 'application/pdf', 0)).not.toThrow();
  });

  it('should reject file exceeding 100MB', () => {
    expect(() => validateFileUpload('big.zip', 'application/zip', MAX_SIZE + 1)).toThrow(`文件大小超过限制 (100MB)`);
  });

  it('should reject file exactly at 100MB + 1 byte', () => {
    expect(() => validateFileUpload('big.zip', 'application/zip', MAX_SIZE + 1)).toThrow();
  });

  it('should allow file exactly at 100MB', () => {
    expect(() => validateFileUpload('big.zip', 'application/zip', MAX_SIZE)).not.toThrow();
  });

  it('should reject .exe files', () => {
    expect(() => validateFileUpload('malware.exe', 'application/octet-stream', 100)).toThrow(
      '不允许上传 .exe 类型的文件'
    );
  });

  it('should reject .bat files', () => {
    expect(() => validateFileUpload('script.bat', 'text/plain', 100)).toThrow('.bat');
  });

  it('should reject .cmd files', () => {
    expect(() => validateFileUpload('script.cmd', 'text/plain', 100)).toThrow('.cmd');
  });

  it('should reject .sh files', () => {
    expect(() => validateFileUpload('script.sh', 'text/x-shellscript', 100)).toThrow('.sh');
  });

  it('should reject .php files', () => {
    expect(() => validateFileUpload('page.php', 'text/plain', 100)).toThrow('.php');
  });

  it('should reject .jsp files', () => {
    expect(() => validateFileUpload('page.jsp', 'text/plain', 100)).toThrow('.jsp');
  });

  it('should reject .py files', () => {
    expect(() => validateFileUpload('script.py', 'text/plain', 100)).toThrow('.py');
  });

  it('should reject .rb files', () => {
    expect(() => validateFileUpload('script.rb', 'text/plain', 100)).toThrow('.rb');
  });

  it('should reject .pl files', () => {
    expect(() => validateFileUpload('script.pl', 'text/plain', 100)).toThrow('.pl');
  });

  it('should reject .dll files', () => {
    expect(() => validateFileUpload('lib.dll', 'application/octet-stream', 100)).toThrow('.dll');
  });

  it('should reject .so files', () => {
    expect(() => validateFileUpload('lib.so', 'application/octet-stream', 100)).toThrow('.so');
  });

  it('should allow files without extension', () => {
    expect(() => validateFileUpload('README', 'text/plain', 100)).not.toThrow();
  });

  it('should check extension case-insensitively', () => {
    expect(() => validateFileUpload('SCRIPT.SH', 'text/plain', 100)).toThrow();
  });

  it('should use last dot for extension extraction', () => {
    expect(() => validateFileUpload('archive.tar.gz', 'application/gzip', 100)).not.toThrow();
    expect(() => validateFileUpload('archive.tar.sh', 'application/x-sh', 100)).toThrow();
  });

  // 以下为 Zod 化后新增的规则（规则定义在 schemas/file.schema.ts）

  it('已知坏样本：空文件名应该拒绝', () => {
    expect(() => validateFileUpload('', 'text/plain', 100)).toThrow('文件名不能为空');
  });

  it('文件名超过 255 字符应该拒绝，正好 255 放行', () => {
    expect(() => validateFileUpload('a'.repeat(256), 'text/plain', 100)).toThrow('文件名不能超过 255 个字符');
    expect(() => validateFileUpload('a'.repeat(255), 'text/plain', 100)).not.toThrow();
  });

  it('mimetype 超过 255 字符应该拒绝', () => {
    expect(() => validateFileUpload('a.txt', 'a'.repeat(256), 100)).toThrow('文件类型不能超过 255 个字符');
  });

  it('大小不是合法字节数（负数 / 小数 / NaN）应该拒绝', () => {
    expect(() => validateFileUpload('a.txt', 'text/plain', -1)).toThrow('文件大小无效');
    expect(() => validateFileUpload('a.txt', 'text/plain', 1.5)).toThrow('文件大小无效');
    expect(() => validateFileUpload('a.txt', 'text/plain', NaN)).toThrow('文件大小无效');
  });

  it('多个问题同时出现时，文案拼成一句话', () => {
    expect(() => validateFileUpload('', 'a'.repeat(300), MAX_SIZE + 1)).toThrow(
      '文件名不能为空, 文件类型不能超过 255 个字符, 文件大小超过限制 (100MB)'
    );
  });
});
