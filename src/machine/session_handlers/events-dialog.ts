import type { WebSocket } from 'ws';
import { logger } from '@shared/utils/logger.js';
import { activeEventConnections } from './events-types.js';
import { sendNotification, sendResponse } from './events-helpers.js';
import type { DialogRespondMessage } from '../schemas/ws-events.schema.js';

interface PendingRemoteDialog {
  id: string;
  dialog: RemoteDialog;
  timeout: NodeJS.Timeout;
}

interface RemoteDialog {
  type(): string;
  message(): string;
  defaultValue(): string;
  accept(promptText?: string): Promise<void>;
  dismiss(): Promise<void>;
}

const pendingDialogs = new Map<string, PendingRemoteDialog>();
let dialogSequence = 0;

function sendToSession(sessionId: string, payload: Record<string, unknown>): void {
  for (const [ws, connection] of activeEventConnections) {
    if (connection.sessionId !== sessionId || ws.readyState !== ws.OPEN) continue;
    sendNotification(ws, 'remoteDialog', payload);
  }
}

async function settleDialog(id: string, action: 'accept' | 'dismiss', promptText?: string): Promise<void> {
  const pending = pendingDialogs.get(id);
  if (!pending) throw new Error('Dialog is no longer active');
  clearTimeout(pending.timeout);
  pendingDialogs.delete(id);
  await pending.dialog[action](promptText);
}

export function observeRemoteDialog(sessionId: string, dialog: RemoteDialog): void {
  const id = `${sessionId}:${++dialogSequence}`;
  const timeout = setTimeout(() => {
    void dialog.dismiss().catch((error: unknown) => {
      logger.debug('Remote dialog fallback dismiss failed', {
        sessionId,
        error: (error as Error).message,
      });
    });
    pendingDialogs.delete(id);
  }, 30_000);
  timeout.unref();
  pendingDialogs.set(id, { id, dialog, timeout });
  sendToSession(sessionId, {
    dialogId: id,
    type: dialog.type(),
    message: dialog.message(),
    defaultValue: dialog.defaultValue(),
  });
}

export function hasPendingRemoteDialog(sessionId: string): boolean {
  for (const pending of pendingDialogs.values()) {
    if (pending.id.startsWith(`${sessionId}:`)) return true;
  }
  return false;
}

export async function handleDialogRespond(
  ws: WebSocket,
  _sessionId: string,
  data: DialogRespondMessage,
  requestType: string,
  requestId?: string | number
): Promise<void> {
  const action = data.action === 'dismiss' ? 'dismiss' : 'accept';
  try {
    await settleDialog(String(data.dialogId), action, data.promptText);
    sendResponse(ws, requestType, { success: true, action }, requestId);
  } catch (error: unknown) {
    sendResponse(ws, requestType, { success: false, error: (error as Error).message }, requestId);
  }
}
