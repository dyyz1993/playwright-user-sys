import { describe, it, expect, afterAll } from 'vitest';
import { spawn, type ChildProcessWithoutNullStreams } from 'child_process';
import * as fs from 'fs';
import * as net from 'net';
import * as os from 'os';
import * as path from 'path';

/**
 * 机器端是独立进程，裸机部署（systemd / launchd）只配机器端自己的环境变量。
 * 管理端配置在模块加载时就要求 ADMIN_PASSWORD / JWT_SECRET，机器端的 import 链一旦把它带进来，
 * 只给机器端变量的部署就起不来（issue #73）。
 *
 * 这里用子进程真实地启动机器端入口：环境里故意只有机器端变量，且 NODE_ENV=production（最严格）。
 * 走到打印"机器端配置:"，说明模块加载和机器端自己的配置校验都过了；之后连不上管理端是预期的，
 * 用例到这一步就把子进程收掉。
 */
const ROOT = path.resolve(__dirname, '../../../..');
const ENTRY = path.join(ROOT, 'src/machine/server.ts');
const TSX_LOADER = path.join(ROOT, 'node_modules/tsx/dist/loader.mjs');
/** MachineServer.start() 的第一条业务日志，早于任何连接管理端的动作 */
const STARTED_MARKER = '机器端配置:';
/** src/config/env.ts 校验失败时的文案 */
const MANAGER_ENV_FAILURE_MARKER = '环境变量验证失败';

/** 拿一个当前空闲的本地端口（拿到后立刻释放，让子进程去监听） */
function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.unref();
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address() as net.AddressInfo;
      server.close(() => resolve(port));
    });
  });
}

/** 只给机器端变量：不继承测试进程的任何业务环境变量 */
function machineOnlyEnv(ports: Record<string, number>, dataDir: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {};
  for (const key of ['PATH', 'HOME', 'TMPDIR', 'LANG']) {
    const value = process.env[key];
    if (value !== undefined) env[key] = value;
  }
  return {
    ...env,
    NODE_ENV: 'production',
    MACHINE_ID: 'bare-startup-test',
    MACHINE_NAME: 'bare-startup-test',
    MACHINE_GRPC_PORT: String(ports.grpc),
    PROXY_PORT: String(ports.proxy),
    MACHINE_HEALTH_PORT: String(ports.health),
    MACHINE_HEALTH_HOST: '127.0.0.1',
    // 没有人监听的端口：注册一定会失败，用例只关心失败之前的启动阶段
    MANAGER_HOST: `127.0.0.1:${ports.manager}`,
    DATA_DIR: dataDir,
    CHROME_PATH: '/nonexistent/chrome',
  };
}

/** 机器端数据目录那一行（MachineServer.start() 里、注册机器之前打的） */
const DATA_DIRS_MARKER = '机器端数据目录:';
/** machine/config.ts 校验失败时的文案 */
const MACHINE_ENV_FAILURE_MARKER = 'Machine config validation failed';

async function freePorts() {
  return {
    grpc: await freePort(),
    proxy: await freePort(),
    health: await freePort(),
    manager: await freePort(),
  };
}

/** 启动机器端子进程，等到它退出并且 stdout / stderr 都读完为止 */
function runUntilExit(env: NodeJS.ProcessEnv, timeoutMs: number): Promise<{ code: number | null; output: string }> {
  return new Promise((resolve, reject) => {
    let output = '';
    const child = spawn(process.execPath, ['--import', TSX_LOADER, ENTRY], {
      cwd: ROOT,
      env,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    const collect = (chunk: Buffer) => {
      output += chunk.toString();
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (error) => reject(error));
    child.on('close', (code) => resolve({ code, output: stripAnsi(output) }));
    setTimeout(() => {
      child.kill('SIGKILL');
      resolve({ code: null, output: stripAnsi(output) });
    }, timeoutMs).unref();
  });
}

type Outcome =
  | { kind: 'started'; output: string }
  | { kind: 'exited'; code: number | null; signal: NodeJS.Signals | null; output: string }
  | { kind: 'timeout'; output: string };

function waitForStart(child: ChildProcessWithoutNullStreams, timeoutMs: number): Promise<Outcome> {
  return new Promise((resolve) => {
    let output = '';
    let settled = false;
    const settle = (outcome: Outcome) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(outcome);
    };
    const collect = (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes(STARTED_MARKER)) settle({ kind: 'started', output });
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    child.on('error', (error) =>
      settle({ kind: 'exited', code: null, signal: null, output: `${output}\nspawn error: ${error.message}` })
    );
    child.on('exit', (code, signal) => settle({ kind: 'exited', code, signal, output }));
    const timer = setTimeout(() => settle({ kind: 'timeout', output }), timeoutMs);
  });
}

/** 收掉子进程（SIGTERM 触发它的优雅退出；迟迟不退就强杀） */
function stopChild(child: ChildProcessWithoutNullStreams): Promise<void> {
  return new Promise((resolve) => {
    const forceKill = setTimeout(() => child.kill('SIGKILL'), 10_000);
    child.once('exit', () => {
      clearTimeout(forceKill);
      resolve();
    });
    if (child.exitCode !== null || child.signalCode !== null) {
      clearTimeout(forceKill);
      resolve();
    } else {
      child.kill('SIGTERM');
    }
  });
}

/**
 * waitForStart 在「机器端配置:」那一行出现时就返回，而它后面紧跟着的日志（数据目录那一行）可能还没到。
 * 这里继续读同一个子进程的输出，直到出现目标行；超时返回目前读到的内容，由调用方断言。
 */
function waitForOutputLine(child: ChildProcessWithoutNullStreams, marker: string, timeoutMs: number): Promise<string> {
  return new Promise((resolve) => {
    let output = '';
    const collect = (chunk: Buffer) => {
      output += chunk.toString();
      if (output.includes(marker)) settle();
    };
    let settled = false;
    const settle = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(stripAnsi(output));
    };
    child.stdout.on('data', collect);
    child.stderr.on('data', collect);
    const timer = setTimeout(settle, timeoutMs);
    if (child.exitCode !== null || child.signalCode !== null) settle();
  });
}
/** 去掉日志里的 ANSI 颜色转义；ESC 用码点拼出来（正则里不允许直接写控制字符） */
const ANSI_ESCAPE = new RegExp(`${String.fromCharCode(27)}\\[[0-9;]*m`, 'g');
const stripAnsi = (text: string) => text.replace(ANSI_ESCAPE, '');

describe('机器端裸机启动', () => {
  const tempDirs: string[] = [];
  let child: ChildProcessWithoutNullStreams | undefined;

  afterAll(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      child.kill('SIGKILL');
      await new Promise((resolve) => child!.once('exit', resolve));
    }
    for (const dir of tempDirs) {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it('只配机器端自己的环境变量（不带 ADMIN_PASSWORD / JWT_SECRET / DB_*）也能启动', { timeout: 90_000 }, async () => {
    const ports = {
      grpc: await freePort(),
      proxy: await freePort(),
      health: await freePort(),
      manager: await freePort(),
    };
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pus-bare-startup-'));
    tempDirs.push(dataDir);

    child = spawn(process.execPath, ['--import', TSX_LOADER, ENTRY], {
      cwd: ROOT,
      env: machineOnlyEnv(ports, dataDir),
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const outcome = await waitForStart(child, 45_000);
    let output = stripAnsi(outcome.output);
    if (outcome.kind !== 'started') {
      const how =
        outcome.kind === 'exited'
          ? `子进程提前退出（code=${outcome.code}, signal=${outcome.signal}）`
          : `${45_000 / 1000} 秒内没有出现启动日志`;
      const hint = output.includes(MANAGER_ENV_FAILURE_MARKER)
        ? '\n机器端在模块加载阶段被管理端的环境变量校验挡住了：有模块经 import 链带进了 src/config（见 architecture/machine-import-boundary.test.ts）'
        : '';
      throw new Error(`${how}。子进程输出：\n${output}${hint}`);
    }

    expect(output).not.toContain(MANAGER_ENV_FAILURE_MARKER);
    expect(output).toContain(STARTED_MARKER);

    // 启动日志里有一行说明数据落在哪（issue #106）；没配 USER_DATA_DIR 时 profile 根目录还是 <cwd>/data/user-data
    output += await waitForOutputLine(child, DATA_DIRS_MARKER, 10_000);
    expect(output).toContain(DATA_DIRS_MARKER);
    expect(output).toContain(`用户数据根目录=${path.join(ROOT, 'data', 'user-data')}`);
    expect(output).toContain(`上传临时目录=${path.join(dataDir, 'temp')}`);
    expect(output).toContain(`截图目录=${path.join(dataDir, 'screenshots')}`);
    expect(output).toContain(`pid 登记目录=${path.join(dataDir, 'run', 'browser-pids')}`);

    // 收掉子进程（SIGTERM 触发它的优雅退出；迟迟不退就强杀）
    await stopChild(child);
  });

  it('配了 USER_DATA_DIR（绝对路径）：启动日志里的 profile 根目录就是它', { timeout: 90_000 }, async () => {
    const ports = await freePorts();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pus-bare-startup-'));
    const userDataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pus-bare-udd-'));
    tempDirs.push(dataDir, userDataDir);

    child = spawn(process.execPath, ['--import', TSX_LOADER, ENTRY], {
      cwd: ROOT,
      env: { ...machineOnlyEnv(ports, dataDir), USER_DATA_DIR: userDataDir },
      stdio: ['ignore', 'pipe', 'pipe'],
    });

    const outcome = await waitForStart(child, 45_000);
    if (outcome.kind !== 'started') {
      throw new Error(`子进程没有走到启动日志（${outcome.kind}）。子进程输出：\n${stripAnsi(outcome.output)}`);
    }
    const output = await waitForOutputLine(child, DATA_DIRS_MARKER, 10_000);
    expect(output).toContain(DATA_DIRS_MARKER);
    expect(output).toContain(`用户数据根目录=${userDataDir}`);

    await stopChild(child);
  });

  // 已知坏样本：根目录 / 和相对路径都是启动即退出，不会带着这种配置跑起来
  it.each([
    ['/', '/'],
    ['相对路径', 'data/user-data'],
  ])('USER_DATA_DIR 是%s：模块加载时就报错退出', { timeout: 60_000 }, async (_label, value) => {
    const ports = await freePorts();
    const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'pus-bare-startup-'));
    tempDirs.push(dataDir);

    const { code, output } = await runUntilExit({ ...machineOnlyEnv(ports, dataDir), USER_DATA_DIR: value }, 45_000);

    expect(code).not.toBe(0);
    expect(output).toContain(MACHINE_ENV_FAILURE_MARKER);
    expect(output).toContain('USER_DATA_DIR');
    expect(output).not.toContain(STARTED_MARKER);
  });
});
