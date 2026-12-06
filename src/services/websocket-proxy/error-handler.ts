import * as stream from 'stream';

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
