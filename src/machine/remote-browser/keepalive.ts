import { logger } from '@shared/utils/logger.js';

/**
 * 远程会话保活（PR-1）：每个活跃远程会话一个定时器，经机器端自己的那条 CDP 连接
 * 发一个轻量的 Browser.getVersion。云侧（cloudflare）的会话有空闲上限（keep_alive 配到上限，
 * 空闲 60 秒云侧也会关、最长 20 分钟），靠 ping 兜住「客户端没发消息但会话还要留着」的场景。
 *
 * ping 失败 = 我们的 CDP 连接已经不在了，按断线处理（onDown → 关闭会话并兜底关远端）。
 * 会话结束必须 stopRemoteKeepalive，否则定时器泄漏。
 */

export const DEFAULT_REMOTE_KEEPALIVE_PING_MS = 45_000;

interface KeepaliveEntry {
  timer: NodeJS.Timeout;
  stopped: boolean;
}

const entries = new Map<string, KeepaliveEntry>();

export interface RemoteKeepaliveOptions {
  /** ping 间隔（毫秒）；缺省 / 非正数用默认 45 秒（env REMOTE_KEEPALIVE_PING_MS 可覆盖，取值在调用方） */
  intervalMs?: number;
  /** ping 失败（连接已断）时的处理，通常是按断线关闭会话 */
  onDown: (sessionId: string) => void | Promise<void>;
}

/** browser 只要提供 target().createCDPSession()（puppeteer Browser / mock 都满足），便于测试注入 */
export type KeepaliveBrowser = { target(): { createCDPSession(): Promise<unknown> } };

async function pingOnce(browser: KeepaliveBrowser): Promise<void> {
  const cdp = (await browser.target().createCDPSession()) as {
    send(command: string, input?: Record<string, unknown>): Promise<unknown>;
    detach(): Promise<void>;
  };
  try {
    await cdp.send('Browser.getVersion');
  } finally {
    await cdp.detach().catch(() => {
      // best-effort 释放调试连接：连接多半已不在，失败不影响 ping 结果
    });
  }
}

export function startRemoteKeepalive(
  sessionId: string,
  browser: KeepaliveBrowser,
  options: RemoteKeepaliveOptions
): void {
  stopRemoteKeepalive(sessionId);
  const intervalMs =
    options.intervalMs && options.intervalMs > 0 ? options.intervalMs : DEFAULT_REMOTE_KEEPALIVE_PING_MS;
  const entry: KeepaliveEntry = { stopped: false, timer: undefined as unknown as NodeJS.Timeout };
  entry.timer = setInterval(() => {
    void pingOnce(browser)
      .then(() => {
        logger.debug(`远程会话保活 ping 成功 (sessionId: ${sessionId})`);
      })
      .catch((error: unknown) => {
        if (entry.stopped) return;
        stopRemoteKeepalive(sessionId);
        logger.warn(`远程会话保活 ping 失败，按断线处理 (sessionId: ${sessionId}):`, error);
        Promise.resolve()
          .then(() => options.onDown(sessionId))
          .catch((downError: unknown) => {
            logger.error(`远程会话保活失败后的断线处理出错 (sessionId: ${sessionId}):`, downError);
          });
      });
  }, intervalMs);
  entry.timer.unref();
  entries.set(sessionId, entry);
}

export function stopRemoteKeepalive(sessionId: string): void {
  const entry = entries.get(sessionId);
  if (!entry) return;
  entry.stopped = true;
  clearInterval(entry.timer);
  entries.delete(sessionId);
}

/** 测试 / 调试用：会话的保活定时器是否还在 */
export function isRemoteKeepaliveActive(sessionId: string): boolean {
  return entries.has(sessionId);
}

/** 停掉所有保活定时器（机器端停机用；单会话关闭走 stopRemoteKeepalive） */
export function stopAllRemoteKeepalives(): void {
  for (const sessionId of Array.from(entries.keys())) {
    stopRemoteKeepalive(sessionId);
  }
}
