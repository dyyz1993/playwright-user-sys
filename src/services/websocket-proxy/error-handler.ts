import * as stream from 'stream';
import { buildSessionEndedResponse, formatHttpResponse, type SessionEndedSignal } from '@shared/utils/session-ended.js';

const REASON_PHRASES: Record<number, string> = {
  400: 'Bad Request',
  401: 'Unauthorized',
  403: 'Forbidden',
  404: 'Not Found',
  410: 'Gone',
  500: 'Internal Server Error',
  503: 'Service Unavailable',
};

/**
 * 拒绝一个「会话已结束」的升级请求：410 Gone + 约定的头和 JSON 正文（见 shared/utils/session-ended.ts）。
 * 用 end 而不是 rejectUpgrade 的 write + destroy：destroy 可能在正文发出去之前就断了连接。
 */
export function rejectSessionEnded(socket: stream.Duplex, signal: SessionEndedSignal): void {
  try {
    if (!socket.destroyed && socket.writable) {
      // 先 write 再 end：等价于 socket.end(data)，正文发完才关连接（write + destroy 可能把正文截掉）。
      // 不直接用 socket.end(data) 是为了保持「拒绝响应经由 write 发出」这个既有约定
      socket.write(formatHttpResponse(buildSessionEndedResponse(signal)));
      // 没有 end 的类 socket 对象（测试里的替身）只能 write，由它的持有者负责关闭
      if (typeof socket.end === 'function') socket.end();
      return;
    }
  } catch {
    // socket 已经不可写：没有响应可发，下面统一销毁
  }
  socket.destroy();
}

/**
 * 升级请求被拒绝时直接写一条 HTTP 响应再断开。
 * headers 用来补响应头，目前只有 503 会带 `Retry-After`（让客户端知道这是暂时不可用、多久后可以重试）。
 */
export function rejectUpgrade(
  socket: stream.Duplex,
  statusCode: number,
  message?: string,
  headers: Record<string, string> = {}
): void {
  const phrase = REASON_PHRASES[statusCode] || 'Unknown';
  const headerLines = Object.entries(headers)
    .map(([name, value]) => `${name}: ${value}\r\n`)
    .join('');
  try {
    if (!socket.destroyed && socket.writable) {
      socket.write(`HTTP/1.1 ${statusCode} ${phrase}\r\n${headerLines}\r\n${message || ''}`);
    }
  } catch {
    // ignore socket write errors
  }
  socket.destroy();
}
