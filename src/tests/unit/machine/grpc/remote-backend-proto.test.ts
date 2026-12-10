/**
 * proto-loader 对「optional 消息字段」的实际取值实测（云端浏览器池化调度，任务硬性要求）
 *
 * RegisterRequest.remote_backend 是 proto3 optional 消息字段，管理端要靠「带没带这个字段」区分
 * 新旧机器端：没带（旧机器端）→ 不动已有的机器类型；带了且 providers 为空 → 明确自报本地。
 * 这里用和 src/machine/grpc/index.ts 完全相同的加载选项真的加载 proto、真的序列化 / 反序列化，
 * 把「没带 / 带了但为空 / 带了且非空」三种情况下 decoded 对象里这个字段的实际值钉死，
 * 管理端的判断逻辑（src/services/machine-grpc/service-handlers.ts 的 Register）以这里的实测为准。
 *
 * SessionResponse 的三个 remote_* 字段同理：本地会话不带，管理端按「默认值」识别。
 */
import { describe, it, expect, afterAll } from 'vitest';
import * as protoLoader from '@grpc/proto-loader';
import { fileURLToPath } from 'url';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';

const protoPath = fileURLToPath(new URL('../../../../shared/protos/machine_service.proto', import.meta.url));

// 与 src/machine/grpc/index.ts 的 loadSync 选项逐项一致（改那边要同步这里）
const LOADER_OPTIONS = { keepCase: true, longs: String, enums: String, defaults: true, oneofs: true } as const;

function loadMessage(path: string, name: string): protoLoader.MessageDefinition<Record<string, unknown>> {
  const definition = protoLoader.loadSync(path, LOADER_OPTIONS);
  return definition[name] as protoLoader.MessageDefinition<Record<string, unknown>>;
}

function roundtrip(message: protoLoader.MessageDefinition<Record<string, unknown>>, value: unknown) {
  return message.deserialize(Buffer.from(message.serialize(value))) as Record<string, unknown>;
}

const fullProtoText = readFileSync(protoPath, 'utf8');

// 「旧机器端 / 旧管理端」= proto 文本里没有字段 8 的版本，写进临时文件按同样方式加载。
// 两个 message 块要整块剥掉（连同大括号），只删引用行会留下孤儿字段让 proto 解析直接失败
function stripRemoteBackendMessages(text: string): string {
  const out: string[] = [];
  let skipping = false;
  let depth = 0;
  for (const line of text.split('\n')) {
    if (!skipping && /message (RemoteProviderInfo|RemoteBackendInfo) \{/.test(line)) {
      skipping = true;
      depth = 1;
      continue;
    }
    if (skipping) {
      depth += (line.match(/\{/g) ?? []).length;
      depth -= (line.match(/\}/g) ?? []).length;
      if (depth <= 0) {
        skipping = false;
      }
      continue;
    }
    if (line.includes('remote_backend')) {
      continue;
    }
    out.push(line);
  }
  return out.join('\n');
}

const oldProtoText = stripRemoteBackendMessages(fullProtoText);
const oldProtoDir = mkdtempSync(join(tmpdir(), 'pus-proto-remote-backend-'));
const oldProtoPath = join(oldProtoDir, 'machine_service.proto');
writeFileSync(oldProtoPath, oldProtoText);

afterAll(() => {
  rmSync(oldProtoDir, { recursive: true, force: true });
});

describe('proto-loader 实测：RegisterRequest.remote_backend（optional 消息字段）', () => {
  const protoText = fullProtoText;

  it('RPT-01: 字段编号固定为 8（7 是 SystemInfo，不复用）', () => {
    expect(protoText).toContain('optional RemoteBackendInfo remote_backend = 8;');
    expect(protoText).toContain('message RemoteProviderInfo');
    expect(protoText).toContain('message RemoteBackendInfo');
  });

  it('RPT-02: 旧机器端（没带 remote_backend）→ 解出来是 undefined（键都不出现，不是 null、不是空对象）', () => {
    const register = loadMessage(protoPath, 'machine.RegisterRequest');
    const decoded = roundtrip(register, {
      machine_id: 'machine-a',
      name: 'machine-a',
      ip_address: '192.0.2.10',
      grpc_port: 50052,
      proxy_port: 8082,
      max_sessions: 10,
    });

    // 实测：proto3 optional 消息字段没带上时，proto-loader（defaults: true）不设这个键，
    // 取值是 undefined——管理端的「没带」判断就是按 undefined / null 兜住
    expect(decoded).toHaveProperty('machine_id', 'machine-a');
    expect(decoded.remote_backend).toBeUndefined();
    expect(Object.prototype.hasOwnProperty.call(decoded, 'remote_backend')).toBe(false);
  });

  it('RPT-03: 带了且 providers 为空（明确自报本地）→ 解出来是 { providers: [] }，与「没带」可区分', () => {
    const register = loadMessage(protoPath, 'machine.RegisterRequest');
    const decoded = roundtrip(register, {
      machine_id: 'machine-a',
      name: 'machine-a',
      ip_address: '192.0.2.10',
      grpc_port: 50052,
      proxy_port: 8082,
      max_sessions: 10,
      remote_backend: { providers: [] },
    });

    expect(decoded.remote_backend).not.toBeNull();
    expect(decoded.remote_backend).not.toBeUndefined();
    expect(decoded.remote_backend).toEqual({ providers: [] });
  });

  it('RPT-04: 带了且非空 → providers 原样往返（max_concurrent 是 int32，数字）', () => {
    const register = loadMessage(protoPath, 'machine.RegisterRequest');
    const decoded = roundtrip(register, {
      machine_id: 'gateway-1',
      name: 'gateway-1',
      ip_address: '192.0.2.20',
      grpc_port: 50052,
      proxy_port: 8082,
      max_sessions: 5,
      remote_backend: {
        providers: [
          { name: 'cf-free', kind: 'cloudflare', max_concurrent: 3 },
          { name: 'ws-1', kind: 'static-ws', max_concurrent: 2 },
        ],
      },
    });

    expect(decoded.remote_backend).toEqual({
      providers: [
        { name: 'cf-free', kind: 'cloudflare', max_concurrent: 3 },
        { name: 'ws-1', kind: 'static-ws', max_concurrent: 2 },
      ],
    });
  });

  it('RPT-05: 旧管理端解析新机器端（带 remote_backend）的字节：不报错、其余字段完好、未知字段被跳过', () => {
    const oldManager = loadMessage(oldProtoPath, 'machine.RegisterRequest');
    const newMachine = loadMessage(protoPath, 'machine.RegisterRequest');

    expect(readFileSync(oldProtoPath, 'utf8')).not.toContain('remote_backend');

    const bytes = Buffer.from(
      newMachine.serialize({
        machine_id: 'gateway-1',
        name: 'gateway-1',
        ip_address: '192.0.2.20',
        grpc_port: 50052,
        proxy_port: 8082,
        max_sessions: 3,
        remote_backend: { providers: [{ name: 'cf-free', kind: 'cloudflare', max_concurrent: 3 }] },
      })
    );

    const decoded = oldManager.deserialize(bytes) as Record<string, unknown>;
    expect(decoded.machine_id).toBe('gateway-1');
    expect(decoded.max_sessions).toBe(3);
    expect(decoded).not.toHaveProperty('remote_backend');
  });

  it('RPT-06: 新机器端解析旧机器端（不带字段 8）的字节：remote_backend 是默认值，其余字段完好', () => {
    const newManager = loadMessage(protoPath, 'machine.RegisterRequest');
    const oldMachine = loadMessage(oldProtoPath, 'machine.RegisterRequest');

    const bytes = Buffer.from(
      oldMachine.serialize({
        machine_id: 'machine-a',
        name: 'machine-a',
        ip_address: '192.0.2.10',
        grpc_port: 50052,
        proxy_port: 8082,
        max_sessions: 10,
      })
    );

    const decoded = newManager.deserialize(bytes) as Record<string, unknown>;
    expect(decoded.machine_id).toBe('machine-a');
    expect(decoded.max_sessions).toBe(10);
    expect(decoded.remote_backend).toBeUndefined();
  });
});

describe('proto-loader 实测：SessionResponse 的 remote_* 字段', () => {
  it("RPT-07: 本地会话（不带 remote_*）→ 三个字段都是默认值（'' / '' / '0'）", () => {
    const sessionResponse = loadMessage(protoPath, 'machine.SessionResponse');
    const decoded = roundtrip(sessionResponse, {
      session_id: 'session-1',
      success: true,
      browser_ws_endpoint: 'ws://192.0.2.10:9222/devtools/browser/x',
      port: 9222,
      error: '',
    });

    expect(decoded.remote_provider).toBe('');
    expect(decoded.remote_session_id).toBe('');
    expect(decoded.remote_started_at_ms).toBe('0');
  });

  it('RPT-08: 远程会话 → 三个字段原样往返；int64 按 longs:String 解成字符串（不是 number / Long 对象）', () => {
    // 本仓库机器端（src/machine/grpc/index.ts）与管理端（src/services/machine-grpc/index.ts）
    // 的 loadSync 选项逐项相同，都是 longs: String——管理端拿到的 remote_started_at_ms
    // 是十进制字符串，PR-2b 用它算墙钟前要先转 number
    const sessionResponse = loadMessage(protoPath, 'machine.SessionResponse');
    const decoded = roundtrip(sessionResponse, {
      session_id: 'session-2',
      success: true,
      browser_ws_endpoint: 'wss://example.test/ws',
      port: 0,
      error: '',
      remote_provider: 'cf-free',
      remote_session_id: 'provider-session-abc',
      remote_started_at_ms: 1760000000000,
    });

    expect(decoded.remote_provider).toBe('cf-free');
    expect(decoded.remote_session_id).toBe('provider-session-abc');
    expect(decoded.remote_started_at_ms).toBe('1760000000000');
    expect(typeof decoded.remote_started_at_ms).toBe('string');
    expect(typeof decoded.remote_started_at_ms).not.toBe('object');
    expect(typeof decoded.remote_started_at_ms).not.toBe('number');
  });
});
