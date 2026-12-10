import type { ChildProcessWithoutNullStreams } from 'child_process';

/** 去掉日志里的 ANSI 颜色转义；ESC 用码点拼出来（正则里不允许直接写控制字符） */
const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
export const stripAnsi = (text: string) => text.replace(ANSI_ESCAPE, '');

/**
 * 子进程输出的单点收集器：一个子进程只挂一次 stdout/stderr 监听，
 * 所有数据块进同一份累计缓冲；「等某一行」先搜已收到的（包括被别的
 * 等待者挂监听之前就到达的数据块），再继续等新数据。
 *
 * 为什么不用「每个等待者自己挂一套监听」：子进程一次 write 的多行日志会被
 * 父进程一次 read 读进同一个数据块（CI 机高负载下必然出现）——首个等待者
 * （等启动标记）消费掉这一块之后，第二个等待者（等数据目录行）就永远收不到
 * 它了，只能等满超时。bare-startup 的用例就栽在这个竞态上。
 */
export class ChildOutputCollector {
  private buffer = '';
  private exited = false;
  private readonly pending: Array<{
    marker: string;
    resolve: (output: string) => void;
    timer: NodeJS.Timeout;
  }> = [];

  constructor(child: ChildProcessWithoutNullStreams) {
    const collect = (chunk: Buffer | string): void => {
      this.buffer += typeof chunk === 'string' ? chunk : chunk.toString();
      this.drain();
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('exit', () => {
      this.exited = true;
      // 退出后不会再有数据：还在等的标记立即按当前累计输出返回（可能不含标记，由调用方断言）
      this.settleAll();
    });
    child.on('error', () => {
      this.exited = true;
      this.settleAll();
    });
  }

  /** 目前累计的全部输出（去 ANSI），给断言用 */
  text(): string {
    return stripAnsi(this.buffer);
  }

  /**
   * 等某一行出现。立即检查已累计的输出（关键：启动等待者挂监听之前 / 消费过的
   * 数据块也在这里），有就马上返回；没有才等新数据块。超时返回目前累计的全部
   * 输出——可能不含标记，由调用方断言。
   */
  waitForLine(marker: string, timeoutMs: number): Promise<string> {
    const immediate = this.check(marker);
    if (immediate !== null) return Promise.resolve(immediate);
    // 退出后不会再有数据，挂等待器只会白等满超时
    if (this.exited) return Promise.resolve(this.text());
    return new Promise((resolve) => {
      const entry: { marker: string; resolve: (output: string) => void; timer: NodeJS.Timeout } = {
        marker,
        resolve,
        timer: undefined as unknown as NodeJS.Timeout,
      };
      entry.timer = setTimeout(() => {
        this.removePending(entry);
        resolve(this.text());
      }, timeoutMs);
      // 不让这个定时器拖住进程退出
      entry.timer.unref?.();
      this.pending.push(entry);
      // 挂等待器期间可能又进了数据
      this.drain();
    });
  }

  /** 标记已在累计输出里：返回全文；否则 null */
  private check(marker: string): string | null {
    const text = this.text();
    return text.includes(marker) ? text : null;
  }

  private removePending(entry: { marker: string; resolve: (output: string) => void; timer: NodeJS.Timeout }): void {
    const index = this.pending.indexOf(entry);
    if (index >= 0) this.pending.splice(index, 1);
    clearTimeout(entry.timer);
  }

  /** 新数据到达：把等到了的等待者全部结算 */
  private drain(): void {
    for (let i = this.pending.length - 1; i >= 0; i--) {
      const entry = this.pending[i];
      const text = this.check(entry.marker);
      if (text !== null) {
        this.removePending(entry);
        entry.resolve(text);
      }
    }
  }

  private settleAll(): void {
    for (const entry of this.pending) {
      clearTimeout(entry.timer);
      entry.resolve(this.text());
    }
    this.pending.length = 0;
  }
}
