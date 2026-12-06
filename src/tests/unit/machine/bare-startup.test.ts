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
    const output = stripAnsi(outcome.output);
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

    // 收掉子进程（SIGTERM 触发它的优雅退出；迟迟不退就强杀）
    await new Promise<void>((resolve) => {
      const forceKill = setTimeout(() => child!.kill('SIGKILL'), 10_000);
      child!.once('exit', () => {
        clearTimeout(forceKill);
        resolve();
      });
      if (child!.exitCode !== null || child!.signalCode !== null) {
        clearTimeout(forceKill);
        resolve();
        return;
      }
      child!.kill('SIGTERM');
    });
  });
});
