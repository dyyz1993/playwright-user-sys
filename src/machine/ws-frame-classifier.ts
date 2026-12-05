/**
 * 统计一条 WebSocket 连接上「数据帧」的个数；只看帧头、不解析内容、不改变流本身。
 *
 * 用途（#99）：原始 CDP 代理连接上，「客户端在用」= 客户端往浏览器发了数据消息。
 * 以前这条路径靠一个每秒刷新活动时间的定时器撑着，客户端脚本挂住、只发心跳时也永远不算空闲。
 * 挂在客户端 socket 的 'data' 事件上旁听即可，不影响 http-proxy 的 pipe（多个 data 监听互不消费）。
 *
 * 按 RFC 6455 只解析帧头：FIN/RSV/opcode、MASK 位、7 位长度，126 → 后面 2 字节、127 → 后面 8 字节，
 * 有 MASK 时再跳 4 字节掩码键。载荷本身不缓存，只记「还差多少字节」。
 */
/** 单帧载荷上限（4 GiB）：超过说明不是正常的 WebSocket 流，按解析不了处理 */
const MAX_FRAME_PAYLOAD = 2 ** 32;

export class DataFrameCounter {
  /** 帧头还没收全时攒着的字节（最多 9 个：2 字节固定头 + 8 字节长度） */
  private pending: Buffer = Buffer.alloc(0);
  /** 当前帧还剩多少字节没收到（载荷 + 掩码键），> 0 表示正处在一帧的中间 */
  private remaining = 0;
  /** 帧边界已经不可信（遇到了解析不了的长度）；之后每块都按数据帧计 */
  private broken = false;

  /** 喂一块刚收到的字节，返回这块里**开始**了几个数据帧（文本 / 二进制 / 延续） */
  push(chunk: Buffer): number {
    // 宁可多算：解析不了之后不再相信任何帧边界，宁可少回收，不能把还在发消息的客户端判成空闲
    if (this.broken) {
      return 1;
    }

    let data = this.pending.length > 0 ? Buffer.concat([this.pending, chunk]) : chunk;
    this.pending = Buffer.alloc(0);
    let dataFrames = 0;

    for (;;) {
      if (this.remaining > 0) {
        // 上一帧的载荷还没收完：这块先补载荷，补完之前不可能开始新的帧
        if (this.remaining > data.length) {
          this.remaining -= data.length;
          return dataFrames;
        }
        data = data.subarray(this.remaining);
        this.remaining = 0;
      }

      if (data.length < 2) {
        this.pending = data;
        return dataFrames;
      }

      const opcode = data[0]! & 0x0f;
      const masked = (data[1]! & 0x80) !== 0;
      const length7 = data[1]! & 0x7f;
      let headerLength = 2;
      let payloadLength = length7;
      if (length7 === 126) {
        headerLength = 4;
        if (data.length < headerLength) {
          this.pending = data;
          return dataFrames;
        }
        payloadLength = data.readUInt16BE(2);
      } else if (length7 === 127) {
        headerLength = 10;
        if (data.length < headerLength) {
          this.pending = data;
          return dataFrames;
        }
        // 用 BigInt 读：readBigUInt64BE 不会把高位截掉，也不会变成浮点
        const length64 = data.readBigUInt64BE(2);
        // 单个 WebSocket 消息不可能超过 4 GiB（CDP 里最大的截图 / 文件也只有几十 MB）。
        // 超出说明要么不是 WebSocket 流、要么帧边界已经错位，按解析不了处理
        if (length64 > BigInt(MAX_FRAME_PAYLOAD)) {
          this.broken = true;
          return dataFrames + 1;
        }
        payloadLength = Number(length64);
      }

      const frameLength = headerLength + (masked ? 4 : 0) + payloadLength;
      if (frameLength > data.length) {
        // 帧头收全了但载荷还没到齐：帧从这块开始，记一次；载荷用计数跳过，不攒字节
        this.remaining = frameLength - data.length;
        data = Buffer.alloc(0);
      } else {
        data = data.subarray(frameLength);
      }

      // 0x0 延续、0x1 文本、0x2 二进制是数据帧；0x8 close / 0x9 ping / 0xa pong 是控制帧，不算活动
      if (opcode === 0x0 || opcode === 0x1 || opcode === 0x2) {
        dataFrames++;
      }
    }
  }
}
