import { describe, it, expect } from 'vitest';
import * as protoLoader from '@grpc/proto-loader';
import { fileURLToPath } from 'url';
import { readFileSync } from 'fs';
import type { ManagerMessage } from '@shared/types/grpc.js';

/**
 * 疑点核实：TS 类型 ManagerMessage 里有 shutdown / request_screenshot / error 三个分支，
 * 但 proto 的 oneof 只有 heartbeat_request / close_browser / restart。
 * 这里用 proto-loader 真实序列化 + 反序列化走一遍，看这三个分支经过线上之后还剩什么。
 */
const protoPath = fileURLToPath(new URL('../../../../shared/protos/machine_service.proto', import.meta.url));
// 与 src/machine/grpc/index.ts 的加载参数保持一致
const definition = protoLoader.loadSync(protoPath, {
  keepCase: true,
  longs: String,
  enums: String,
  defaults: true,
  oneofs: true,
});
const ManagerMessageType = definition['machine.ManagerMessage'] as protoLoader.MessageDefinition<
  Record<string, unknown>
>;

function overTheWire(message: ManagerMessage): Record<string, unknown> {
  const buffer = Buffer.from(ManagerMessageType.serialize(message as Record<string, unknown>));
  return ManagerMessageType.deserialize(buffer, ManagerMessageType);
}

/** 去掉值为 null / undefined 的 key，只看线上真正"还剩什么" */
function remaining(message: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(message).filter(([, value]) => value !== null && value !== undefined));
}

describe('ManagerMessage 线上往返 —— proto oneof 只有三个分支', () => {
  it('proto 源文件里 ManagerMessage 的 oneof 确实只有 heartbeat_request / close_browser / restart', () => {
    const protoSource = readFileSync(protoPath, 'utf-8');
    const block = protoSource.match(/message ManagerMessage \{[\s\S]*?oneof message \{([\s\S]*?)\}/);
    expect(block).not.toBeNull();
    const names = (block?.[1] ?? '')
      .split('\n')
      .map((line) => line.trim().split(/\s+/)[1])
      .filter(Boolean)
      .sort();
    expect(names).toEqual(['close_browser', 'heartbeat_request', 'restart']);
    expect(names).not.toContain('shutdown');
    expect(names).not.toContain('request_screenshot');
    expect(names).not.toContain('error');
  });

  it.each([
    ['heartbeat_request', { heartbeat_request: { timestamp: 1700000000000 } }],
    ['close_browser', { close_browser: { session_id: 'sess-1' } }],
    ['restart', { restart: { timestamp: 1700000000000 } }],
  ] as const)('proto 里有的分支 %s 线上往返后保留', (_label, message) => {
    const received = remaining(overTheWire(message as ManagerMessage));
    expect(received[Object.keys(message)[0]]).toBeDefined();
    // 线上不是 0 字节：真的带上了内容
    expect(ManagerMessageType.serialize(message as never).length).toBeGreaterThan(0);
  });

  it.each([
    // 已知坏样本：这三个分支只在 TS 类型里存在
    ['shutdown', { shutdown: { timestamp: 1700000000000, permanent: true } }],
    ['request_screenshot', { request_screenshot: { session_id: 'sess-1' } }],
    ['error', { error: { message: '缺少机器 ID' } }],
  ] as const)('proto 里没有的分支 %s 线上往返后丢失', (field, message) => {
    const received = remaining(overTheWire(message as ManagerMessage));
    expect(received).not.toHaveProperty(field);
    // 序列化出来就是 0 字节：等价于一条空消息，machine 那边只会收到一个空对象
    expect(Buffer.from(ManagerMessageType.serialize(message as never)).length).toBe(0);
    expect(received).toEqual(remaining(overTheWire({} as ManagerMessage)));
  });

  it('空消息往返后是一个没有任何分支的空对象', () => {
    // 没被选中的子消息字段在 deserialize 的结果里是 undefined（不是 null）
    expect(overTheWire({} as ManagerMessage)).toEqual({});
  });

  it('shutdown 和 restart 同时设置时只有 restart 能过线（shutdown 被丢弃）', () => {
    const received = remaining(
      overTheWire({ restart: { timestamp: 1 }, shutdown: { permanent: true } } as ManagerMessage)
    );
    expect(received).toHaveProperty('restart');
    expect(received).not.toHaveProperty('shutdown');
  });
});
