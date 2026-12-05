import { describe, it, expect } from 'vitest';
import { DataFrameCounter } from '../../../machine/ws-frame-classifier.js';

/**
 * DataFrameCounter：只看帧头，数「客户端 → 浏览器」方向上开始的数据帧。
 * 帧由下面的 frame() 按 RFC 6455 手工拼出来，不依赖任何 ws 库。
 */

const TEXT = 0x1;
const BINARY = 0x2;
const CONTINUATION = 0x0;
const CLOSE = 0x8;
const PING = 0x9;
const PONG = 0xa;

const MASK_KEY = Buffer.from([0x11, 0x22, 0x33, 0x44]);

interface FrameOptions {
  mask?: boolean;
  rsv1?: boolean;
  fin?: boolean;
  /** 强制用 126 / 127 扩展长度编码（哪怕载荷很短） */
  lengthEncoding?: 7 | 16 | 64;
}

function frame(opcode: number, payload: Buffer, options: FrameOptions = {}): Buffer {
  const { mask = true, rsv1 = false, fin = true, lengthEncoding = 'auto' } = options;
  const first = (fin ? 0x80 : 0) | (rsv1 ? 0x40 : 0) | opcode;
  const len = payload.length;
  const encoding = lengthEncoding === 'auto' ? (len < 126 ? 7 : len < 65536 ? 16 : 64) : lengthEncoding;

  const header = Buffer.alloc(encoding === 7 ? 2 : encoding === 16 ? 4 : 10);
  header[0] = first;
  const maskBit = mask ? 0x80 : 0;
  if (encoding === 7) {
    header[1] = maskBit | len;
  } else if (encoding === 16) {
    header[1] = maskBit | 126;
    header.writeUInt16BE(len, 2);
  } else {
    header[1] = maskBit | 127;
    header.writeBigUInt64BE(BigInt(len), 2);
  }
  if (!mask) {
    return Buffer.concat([header, payload]);
  }
  const masked = Buffer.from(payload.map((byte, index) => byte ^ MASK_KEY[index % 4]));
  return Buffer.concat([header, MASK_KEY, masked]);
}

/** 切成 n 段，保证每段非空（长度不够时就按字节切） */
function split(buffer: Buffer, parts: number): Buffer[] {
  const size = Math.max(1, Math.floor(buffer.length / parts));
  const chunks: Buffer[] = [];
  for (let offset = 0; offset < buffer.length; offset += size) {
    chunks.push(buffer.subarray(offset, Math.min(buffer.length, offset + size)));
  }
  return chunks;
}

describe('DataFrameCounter: 控制帧不算活动', () => {
  it('ping / pong / close 单独一帧都计 0', () => {
    for (const opcode of [PING, PONG, CLOSE]) {
      const counter = new DataFrameCounter();
      expect(counter.push(frame(opcode, Buffer.alloc(4))), `opcode 0x${opcode.toString(16)}`).toBe(0);
    }
  });

  it('Python websockets 风格的持续 ping：连喂 10 个 ping 仍然是 0', () => {
    const counter = new DataFrameCounter();
    const pings = Buffer.concat(Array.from({ length: 10 }, () => frame(PING, Buffer.alloc(4))));
    expect(counter.push(pings)).toBe(0);
  });
});

describe('DataFrameCounter: 数据帧', () => {
  it('带掩码的文本帧计 1', () => {
    const counter = new DataFrameCounter();
    expect(counter.push(frame(TEXT, Buffer.from('{"id":1,"method":"Runtime.evaluate"}')))).toBe(1);
  });

  it('不带掩码的文本帧（服务端方向 / 通用解析）同样计 1', () => {
    const counter = new DataFrameCounter();
    expect(counter.push(frame(TEXT, Buffer.from('hello'), { mask: false }))).toBe(1);
  });

  it('二进制帧计 1', () => {
    const counter = new DataFrameCounter();
    expect(counter.push(frame(BINARY, Buffer.from([1, 2, 3])))).toBe(1);
  });

  it('分片消息：首帧 + 两个延续帧 = 3 个数据帧', () => {
    const counter = new DataFrameCounter();
    const message = Buffer.concat([
      frame(TEXT, Buffer.from('part-1'), { fin: false }),
      frame(CONTINUATION, Buffer.from('part-2'), { fin: false }),
      frame(CONTINUATION, Buffer.from('part-3'), { fin: true }),
    ]);
    expect(counter.push(message)).toBe(3);
  });

  it('一块里有多帧（夹杂 ping）：只数其中的数据帧', () => {
    const counter = new DataFrameCounter();
    const chunk = Buffer.concat([
      frame(TEXT, Buffer.from('a')),
      frame(PING, Buffer.alloc(4)),
      frame(BINARY, Buffer.from([9])),
      frame(TEXT, Buffer.from('b')),
      frame(PONG, Buffer.alloc(4)),
    ]);
    expect(counter.push(chunk)).toBe(3);
  });

  it('空数据帧（空载荷）也算一帧', () => {
    const counter = new DataFrameCounter();
    expect(counter.push(frame(TEXT, Buffer.alloc(0)))).toBe(1);
  });
});

describe('DataFrameCounter: 跨块', () => {
  it('一帧跨多块：帧头所在的那块计 1，后续载荷块计 0', () => {
    const whole = frame(TEXT, Buffer.alloc(300, 0x41));
    const counter = new DataFrameCounter();
    const [first, ...rest] = split(whole, 5);
    expect(counter.push(first)).toBe(1);
    for (const chunk of rest) {
      expect(counter.push(chunk)).toBe(0);
    }
  });

  it('帧头被切成两块：前半块计 0，后半块计 1，之后帧边界仍然正确', () => {
    const whole = frame(TEXT, Buffer.from('hello world'));
    const counter = new DataFrameCounter();
    // 固定头只有 2 个字节：在第 1 个字节后面切开，帧头才真正落在两块里
    expect(counter.push(whole.subarray(0, 1))).toBe(0);
    expect(counter.push(whole.subarray(1))).toBe(1);
    expect(counter.push(frame(PING, Buffer.alloc(4)))).toBe(0);
    expect(counter.push(frame(TEXT, Buffer.from('next')))).toBe(1);
  });

  it('扩展长度的 8 字节长度段被切开也能对齐', () => {
    const whole = frame(TEXT, Buffer.alloc(50, 0x42), { lengthEncoding: 64 });
    const counter = new DataFrameCounter();
    // 2 字节固定头 + 8 字节长度 = 10 字节帧头，在第 7 个字节处切开
    expect(counter.push(whole.subarray(0, 7))).toBe(0);
    expect(counter.push(whole.subarray(7, 11))).toBe(1);
    expect(counter.push(whole.subarray(11))).toBe(0);
  });

  it('任意切法：逐字节喂与整块喂结果一致（3 个数据帧 + 2 个 ping）', () => {
    const whole = Buffer.concat([
      frame(TEXT, Buffer.from('first-message')),
      frame(PING, Buffer.alloc(4)),
      frame(BINARY, Buffer.from([1, 2, 3, 4, 5])),
      frame(PONG, Buffer.alloc(4)),
      frame(TEXT, Buffer.from('third')),
    ]);
    const counter = new DataFrameCounter();
    let total = 0;
    for (const byte of whole) {
      total += counter.push(Buffer.from([byte]));
    }
    expect(total).toBe(3);
  });

  it('任意切法：相邻两帧的边界落在两块之间时不会串帧', () => {
    const first = frame(TEXT, Buffer.from('aa'));
    const second = frame(BINARY, Buffer.from('bb'));
    const counter = new DataFrameCounter();
    // 第一帧的最后 1 字节和第二帧的第 1 字节在同一块里
    expect(counter.push(first.subarray(0, first.length - 1))).toBe(1);
    expect(counter.push(Buffer.concat([first.subarray(first.length - 1), second.subarray(0, 1)]))).toBe(0);
    expect(counter.push(second.subarray(1))).toBe(1);
  });
});

describe('DataFrameCounter: 扩展长度', () => {
  it('126：2 字节长度（载荷 126 / 300 字节）', () => {
    for (const size of [126, 300, 65535]) {
      const counter = new DataFrameCounter();
      expect(counter.push(frame(TEXT, Buffer.alloc(size, 0x1))), `载荷 ${size}`).toBe(1);
      expect(counter.push(frame(TEXT, Buffer.from('after')))).toBe(1);
    }
  });

  it('127：8 字节长度（载荷 65536 字节）', () => {
    const counter = new DataFrameCounter();
    expect(counter.push(frame(TEXT, Buffer.alloc(65536, 0x2)))).toBe(1);
    expect(counter.push(frame(TEXT, Buffer.from('after')))).toBe(1);
  });

  it('127：超过 2^31 的 64 位长度不溢出（帧头解析后仍在等载荷）', () => {
    // 2 GiB + 5：Number 能精确表示，不能被读成带符号的 32 位整数（会变成负数）
    const payloadLength = 2 ** 31 + 5;
    const header = Buffer.alloc(10);
    header[0] = 0x81;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(payloadLength), 2);
    const counter = new DataFrameCounter();
    expect(counter.push(Buffer.concat([header, MASK_KEY, Buffer.from('body')]))).toBe(1);
    // 载荷还远没到：后面来的块都只是载荷的一部分
    expect(counter.push(Buffer.alloc(64 * 1024))).toBe(0);
  });

  it('短载荷但发送方用了 126 / 127 编码：照样解析', () => {
    const counter = new DataFrameCounter();
    expect(counter.push(frame(TEXT, Buffer.from('x'), { lengthEncoding: 16 }))).toBe(1);
    expect(counter.push(frame(TEXT, Buffer.from('y'), { lengthEncoding: 64 }))).toBe(1);
    expect(counter.push(frame(PING, Buffer.alloc(4)))).toBe(0);
  });
});

describe('DataFrameCounter: permessage-deflate', () => {
  it('RSV1 置位的帧按数据帧计，且不影响后面的帧边界', () => {
    const counter = new DataFrameCounter();
    // 协商 deflate 后：首帧 RSV1=1，载荷是压缩后的字节（这里随便填）
    expect(counter.push(frame(TEXT, Buffer.from([0xf2, 0x48, 0xcd, 0xc9, 0xc9, 0x07, 0x00]), { rsv1: true }))).toBe(1);
    expect(counter.push(frame(TEXT, Buffer.from([0xf2, 0x48, 0xcd, 0xc9, 0xc9, 0x07, 0x00]), { rsv1: true }))).toBe(1);
    expect(counter.push(frame(PING, Buffer.alloc(4), { rsv1: true }))).toBe(0);
  });

  it('RSV1 置位的分片消息：延续帧也算数据帧', () => {
    const counter = new DataFrameCounter();
    const message = Buffer.concat([
      frame(TEXT, Buffer.from([0x01, 0x02]), { rsv1: true, fin: false }),
      frame(CONTINUATION, Buffer.from([0x03]), { fin: true }),
    ]);
    expect(counter.push(message)).toBe(2);
  });
});

describe('DataFrameCounter: 解析不了时宁可多算', () => {
  const absurdHeaders: Array<[string, Buffer]> = [
    [
      '127 长度 8 个字节全是 0xff（> Number.MAX_SAFE_INTEGER）',
      Buffer.from([0x81, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]),
    ],
    [
      '127 长度 2^40（能精确表示，但单个消息不可能这么大）',
      Buffer.from([0x82, 0xff, 0x00, 0x00, 0x01, 0x00, 0x00, 0x00, 0x00, 0x00]),
    ],
  ];

  it.each(absurdHeaders)('%s：这一块按有数据帧计（≥ 1）', (_label, header) => {
    const counter = new DataFrameCounter();
    expect(counter.push(header)).toBeGreaterThanOrEqual(1);
  });

  it('解析坏了之后不再相信自己的帧边界：后面每块都按有数据帧计', () => {
    const counter = new DataFrameCounter();
    const absurd = Buffer.from([0x81, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
    counter.push(absurd);
    // 这一块看起来像 ping，但帧边界已经不可信，不能据此判定「客户端没在发消息」
    expect(counter.push(frame(PING, Buffer.alloc(4)))).toBeGreaterThanOrEqual(1);
    expect(counter.push(Buffer.from('anything'))).toBeGreaterThanOrEqual(1);
  });

  it('长度超过 2^32（4 GiB，单个 CDP 消息不可能这么大）同样按解析不了处理', () => {
    const header = Buffer.alloc(10);
    header[0] = 0x82;
    header[1] = 0x80 | 127;
    header.writeBigUInt64BE(BigInt(2 ** 32 + 1), 2);
    const counter = new DataFrameCounter();
    expect(counter.push(header)).toBeGreaterThanOrEqual(1);
  });

  it('保留 opcode（0x3~0x7、0xb~0xf）：不是数据帧，不计', () => {
    const counter = new DataFrameCounter();
    for (const opcode of [0x3, 0x7, 0xb, 0xf]) {
      expect(counter.push(frame(opcode, Buffer.alloc(2))), `opcode 0x${opcode.toString(16)}`).toBe(0);
    }
  });
});

describe('DataFrameCounter: upgrade 的 head 先喂的用法', () => {
  it('head 里是半个帧头：先喂 head 保证后面的帧边界对齐', () => {
    const whole = frame(TEXT, Buffer.from('hello'));
    const counter = new DataFrameCounter();
    const head = whole.subarray(0, 1); // 只有帧头的第 1 个字节
    counter.push(head); // proxy 不看 head 这一次的返回值（接入那一刻已经算过活动）
    expect(counter.push(whole.subarray(1))).toBe(1);
    expect(counter.push(frame(TEXT, Buffer.from('again')))).toBe(1);
  });

  it('head 是完整的几帧：之后的块仍按帧解析', () => {
    const head = Buffer.concat([frame(TEXT, Buffer.from('a')), frame(PING, Buffer.alloc(4))]);
    const counter = new DataFrameCounter();
    counter.push(head);
    expect(counter.push(frame(TEXT, Buffer.from('b')))).toBe(1);
  });

  it('空 head（Buffer.alloc(0)）不影响后续解析', () => {
    const counter = new DataFrameCounter();
    expect(counter.push(Buffer.alloc(0))).toBe(0);
    expect(counter.push(frame(TEXT, Buffer.from('b')))).toBe(1);
  });

  it('帧头正好在 head 里结束：下一段载荷不会被误当成新帧', () => {
    const whole = frame(TEXT, Buffer.alloc(200, 0x33));
    const counter = new DataFrameCounter();
    counter.push(whole.subarray(0, 8)); // 2 字节固定头 + 4 字节掩码 + 2 字节载荷
    expect(counter.push(whole.subarray(8))).toBe(0);
    expect(counter.push(frame(BINARY, Buffer.from('x')))).toBe(1);
  });
});

describe('DataFrameCounter: 不改变流', () => {
  it('push 不修改传入的块（http-proxy 还要把同一块写出去）', () => {
    const chunk = frame(TEXT, Buffer.from('payload'));
    const copy = Buffer.from(chunk);
    new DataFrameCounter().push(chunk);
    expect(chunk.equals(copy)).toBe(true);
  });

  it('喂了大量小块后内部缓冲不会无限增长（载荷长度用计数记，不攒字节）', () => {
    const counter = new DataFrameCounter();
    const header = Buffer.alloc(4);
    header[0] = 0x81;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(60000, 2);
    counter.push(Buffer.concat([header, MASK_KEY]));
    for (let i = 0; i < 1000; i++) {
      counter.push(Buffer.alloc(60));
    }
    // 60000 字节载荷喂完后，下一帧应从干净的状态开始解析
    expect(counter.push(frame(TEXT, Buffer.from('done')))).toBe(1);
  });
});

describe('DataFrameCounter: 对拍', () => {
  it('多帧流按任意位置两刀切开，计数之和与整块一致', () => {
    const whole = Buffer.concat([
      frame(TEXT, Buffer.from('one')),
      frame(BINARY, Buffer.alloc(200, 0x9)),
      frame(PING, Buffer.alloc(4)),
      frame(TEXT, Buffer.from('three')),
      frame(CONTINUATION, Buffer.from('tail'), { fin: false }),
    ]);
    const expected = new DataFrameCounter().push(whole);
    expect(expected).toBe(4);
    for (const cut of [1, 3, 9, 10, 14, 203, whole.length - 1]) {
      const counter = new DataFrameCounter();
      const got = counter.push(whole.subarray(0, cut)) + counter.push(whole.subarray(cut));
      expect(got, `在 ${cut} 处切开`).toBe(expected);
    }
  });
});
