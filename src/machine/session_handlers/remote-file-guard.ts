import type { WebSocket } from 'ws';
import { sendResponse } from './events-helpers.js';

/**
 * 云端（远程浏览器）会话的文件操作守卫（PR-1）：
 * 远程浏览器的文件系统在云上，本机的上传临时目录 / 下载目录 / DOM.setFileInputFiles
 * 对它全都无效——不能等走到落盘那一步才报一个莫名的错，入口处直接回结构化错误。
 */
export const REMOTE_FILE_UNSUPPORTED_MESSAGE = '云端会话暂不支持本机文件上传/下载';

/** 会话是不是远程浏览器会话（SessionInfo.remote 存在）。动态 import 避免 events handler ↔ browser.service 的加载环 */
export async function isRemoteBrowserSession(sessionId: string): Promise<boolean> {
  const { browserService } = await import('../browser.service.js');
  return Boolean(browserService.getSession(sessionId)?.remote);
}

/** 回结构化错误（模仿现有 sendResponse 的 { success, error } 格式） */
export function sendRemoteFileUnsupported(ws: WebSocket, requestType: string, requestId?: string | number): void {
  sendResponse(ws, requestType, { success: false, error: REMOTE_FILE_UNSUPPORTED_MESSAGE }, requestId);
}
