import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import * as grpc from '@grpc/grpc-js';
import { GRPC_AUTH_METADATA_KEY } from '@shared/grpc/auth.js';
import { ConnectionCommands } from '../../../../services/machine-grpc/connection-commands.js';
import type { ConnectionPool } from '../../../../services/machine-grpc/connection-pool.js';

/**
 * manager → machine 的 7 个 gRPC 调用：配置了 GRPC_AUTH_SECRET 时每次调用都带 x-grpc-auth，
 * 且原有的 machine_id 不受影响；未配置时不带这个键。
 */

const SECRET = 'unit-test-manager-secret-0123456789';

type CallArgs = unknown[];
type FakeClient = Record<string, (...args: CallArgs) => void>;

function createFakeClient(record: Map<string, CallArgs>): FakeClient {
  const respond =
    (method: string, response: unknown) =>
    (...args: CallArgs) => {
      record.set(method, args);
      const callback = args[args.length - 1] as (err: null, value: unknown) => void;
      callback(null, response);
    };
  return {
    LaunchBrowser: respond('LaunchBrowser', { session_id: 's1', port: 9222 }),
    CloseBrowser: respond('CloseBrowser', { session_id: 's1', status: 'closed' }),
    GetMachineStatus: respond('GetMachineStatus', { machine_id: 'machine-1', online: true }),
    TransferFile: respond('TransferFile', { session_id: 's1', success: true }),
    DownloadAndInjectFile: respond('DownloadAndInjectFile', { session_id: 's1', success: true }),
    InjectFile: respond('InjectFile', { session_id: 's1', success: true }),
    ReclaimIdleSessions: respond('ReclaimIdleSessions', { reclaimed_session_ids: [], skipped: 0 }),
  };
}

function createPool(client: FakeClient) {
  return {
    has: vi.fn().mockReturnValue(true),
    getClient: vi.fn().mockResolvedValue(client),
  } as unknown as ConnectionPool;
}

/** 逐个调 6 个方法，返回"方法名 → 传给客户端的 Metadata" */
async function invokeAll(pool: ConnectionPool, record: Map<string, CallArgs>) {
  const commands = new ConnectionCommands(pool);
  await commands.launchBrowser('machine-1', 's1', {});
  await commands.closeBrowser('machine-1', 's1');
  await commands.getMachineStatus('machine-1');
  await commands.transferFile('machine-1', 's1', 'a.txt', Buffer.from('a'));
  await commands.downloadAndInjectFile('machine-1', {
    sessionId: 's1',
    url: 'https://example.com/a.pdf',
    selector: 'input',
  });
  await commands.reclaimIdleSessions('machine-1', { minIdleMs: 1000, maxCount: 1 });
  await commands.injectFile('machine-1', { sessionId: 's1', machineFilePath: '/tmp/a.pdf', selector: 'input' });

  const metadataByMethod = new Map<string, grpc.Metadata>();
  for (const [method, args] of record) {
    const metadata = args.find((arg): arg is grpc.Metadata => arg instanceof grpc.Metadata);
    expect(metadata, `${method} 没有传 Metadata`).toBeInstanceOf(grpc.Metadata);
    if (metadata) metadataByMethod.set(method, metadata);
  }
  return metadataByMethod;
}

const METHODS = [
  'LaunchBrowser',
  'CloseBrowser',
  'GetMachineStatus',
  'TransferFile',
  'DownloadAndInjectFile',
  'InjectFile',
  'ReclaimIdleSessions',
];

describe('ConnectionCommands: gRPC 鉴权元数据（manager → machine）', () => {
  const original = process.env.GRPC_AUTH_SECRET;

  beforeEach(() => {
    delete process.env.GRPC_AUTH_SECRET;
  });

  afterEach(() => {
    if (original === undefined) {
      delete process.env.GRPC_AUTH_SECRET;
    } else {
      process.env.GRPC_AUTH_SECRET = original;
    }
  });

  it('未配置密钥：7 个调用都不带 x-grpc-auth，machine_id 照旧', async () => {
    const record = new Map<string, CallArgs>();
    const metadataByMethod = await invokeAll(createPool(createFakeClient(record)), record);

    expect([...metadataByMethod.keys()].sort()).toEqual([...METHODS].sort());
    for (const [method, metadata] of metadataByMethod) {
      expect(metadata.get(GRPC_AUTH_METADATA_KEY), method).toEqual([]);
      expect(metadata.get('machine_id'), method).toEqual(['machine-1']);
    }
  });

  it('配置密钥：7 个调用每次都带 x-grpc-auth 且值正确，machine_id 还在', async () => {
    process.env.GRPC_AUTH_SECRET = SECRET;
    const record = new Map<string, CallArgs>();
    const metadataByMethod = await invokeAll(createPool(createFakeClient(record)), record);

    expect([...metadataByMethod.keys()].sort()).toEqual([...METHODS].sort());
    for (const [method, metadata] of metadataByMethod) {
      expect(metadata.get(GRPC_AUTH_METADATA_KEY), method).toEqual([SECRET]);
      expect(metadata.get('machine_id'), method).toEqual(['machine-1']);
    }
  });

  it('密钥在调用时读取：运行中改了环境变量，下一次调用立即带上', async () => {
    const record = new Map<string, CallArgs>();
    const pool = createPool(createFakeClient(record));
    const commands = new ConnectionCommands(pool);

    await commands.getMachineStatus('machine-1');
    const before = record.get('GetMachineStatus')?.[1];
    expect(before).toBeInstanceOf(grpc.Metadata);

    process.env.GRPC_AUTH_SECRET = SECRET;
    await commands.getMachineStatus('machine-1');
    const after = record.get('GetMachineStatus')?.[1];
    expect(after).toBeInstanceOf(grpc.Metadata);
    expect(after).not.toBe(before);
    expect((after as grpc.Metadata).get(GRPC_AUTH_METADATA_KEY)).toEqual([SECRET]);
    expect((before as grpc.Metadata).get(GRPC_AUTH_METADATA_KEY)).toEqual([]);
  });
});
