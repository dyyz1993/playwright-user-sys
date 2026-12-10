/**
 * ChildOutputCollector 单元测试。
 * 针对 bare-startup 用例踩到的竞态：子进程一次 write 的多行日志会被父进程
 * 一次 read 读进同一个数据块，「每个等待者自己挂监听」的旧写法里，第二个
 * 等待者永远收不到首个等待者消费掉的数据块。收集器单点挂监听、从同一份
 * 累计输出里找标记，下面用假流写确定性的同块到达用例。
 * （改造前的旧实现在这份假流用例上等满超时且不含目标行，红灯记录见
 * PR 描述；本文件只保留修复后的行为。）
 */
import { EventEmitter } from 'node:events';
import { describe, it, expect } from 'vitest';
import type { ChildProcessWithoutNullStreams } from 'child_process';
import { ChildOutputCollector } from './child-output-collector.js';

const STARTED_MARKER = '机器端配置:';
const DATA_DIRS_MARKER = '机器端数据目录:';
const BOTH_LINES = `${STARTED_MARKER} {...}\n机器端数据目录: 用户数据根目录=/tmp/ud, 上传临时目录=/tmp/temp\n`;

/** 最小子进程替身：stdout / stderr 是 EventEmitter，exit 也是事件 */
function makeFakeChild(): ChildProcessWithoutNullStreams {
  const stdout = new EventEmitter();
  const stderr = new EventEmitter();
  const child = Object.assign(new EventEmitter(), {
    stdout,
    stderr,
    exitCode: null,
    signalCode: null,
    kill: () => true,
  });
  return child as unknown as ChildProcessWithoutNullStreams;
}

describe('ChildOutputCollector', () => {
  it('目标行和上一个标记在同一个数据块里到达：两个等待者都立即拿到', async () => {
    const child = makeFakeChild();
    const collector = new ChildOutputCollector(child);
    // 模拟 waitForStart 与 waitForOutputLine 几乎同时挂上等待
    const started = collector.waitForLine(STARTED_MARKER, 5_000);
    const dataDirs = collector.waitForLine(DATA_DIRS_MARKER, 5_000);
    // 两行在一次 write 里一起到达（CI 机高负载下父进程一次 read 的真实形态）
    (child.stdout as EventEmitter).emit('data', Buffer.from(BOTH_LINES, 'utf-8'));

    const [out1, out2] = await Promise.all([started, dataDirs]);
    expect(out1).toContain(STARTED_MARKER);
    expect(out2).toContain(DATA_DIRS_MARKER);
    expect(out2).toContain('用户数据根目录=/tmp/ud');
  });

  it('数据在等待者挂上之前就到达（被前面的等待消费过）：立即返回，不等满超时', async () => {
    const child = makeFakeChild();
    const collector = new ChildOutputCollector(child);
    (child.stdout as EventEmitter).emit('data', Buffer.from(BOTH_LINES, 'utf-8'));

    const startedAt = Date.now();
    const output = await collector.waitForLine(DATA_DIRS_MARKER, 5_000);
    // 立即返回（标记已在累计输出里），而不是等满 5 秒超时
    expect(Date.now() - startedAt).toBeLessThan(1_000);
    expect(output).toContain(DATA_DIRS_MARKER);
  });

  it('超时：返回目前累计的全部输出（可能不含标记，由调用方断言）', async () => {
    const child = makeFakeChild();
    const collector = new ChildOutputCollector(child);
    (child.stdout as EventEmitter).emit('data', Buffer.from('别的日志\n', 'utf-8'));

    const startedAt = Date.now();
    const output = await collector.waitForLine(DATA_DIRS_MARKER, 150);
    expect(Date.now() - startedAt).toBeGreaterThanOrEqual(140);
    expect(output).toContain('别的日志');
    expect(output).not.toContain(DATA_DIRS_MARKER);
  });

  it('子进程退出：还没等到的标记立即按当前累计输出返回；退出后再挂等待也不挂住', async () => {
    const child = makeFakeChild();
    const collector = new ChildOutputCollector(child);
    const pending = collector.waitForLine(DATA_DIRS_MARKER, 5_000);
    (child as unknown as EventEmitter).emit('exit', 1, null);
    await expect(pending).resolves.toBe('');

    // 退出后新挂的等待同样立即返回
    const output = await collector.waitForLine(DATA_DIRS_MARKER, 5_000);
    expect(output).toBe('');
  });

  it('stdout 与 stderr 都进同一份累计输出', async () => {
    const child = makeFakeChild();
    const collector = new ChildOutputCollector(child);
    (child.stdout as EventEmitter).emit('data', Buffer.from('stdout 日志\n', 'utf-8'));
    (child.stderr as EventEmitter).emit('data', Buffer.from(`${DATA_DIRS_MARKER} 在 stderr\n`, 'utf-8'));
    const output = await collector.waitForLine(DATA_DIRS_MARKER, 5_000);
    expect(output).toContain('stdout 日志');
    expect(output).toContain('在 stderr');
  });

  it('text() 返回去 ANSI 后的累计输出', () => {
    const child = makeFakeChild();
    const collector = new ChildOutputCollector(child);
    const esc = String.fromCharCode(27);
    (child.stdout as EventEmitter).emit('data', Buffer.from(`${esc}[31m红字${esc}[0m\n`, 'utf-8'));
    expect(collector.text()).toBe('红字\n');
  });
});
