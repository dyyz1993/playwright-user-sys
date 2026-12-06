/**
 * 机器端 MachineServer / 管理端启动与注册（起真实子进程，用 SQLite，不需要 MySQL 和浏览器）
 *
 * - 前半部分：src/machine/app.ts 的导出和 MachineServer 原型上的方法（纯模块检查）
 * - 后半部分：spawn 管理端和机器端，等管理端 /health 就绪、机器端注册到管理端，并检查机器端日志里没有启动期 TypeError
 *
 * 子进程不继承单测进程的 DB_PATH：管理端自己用一个临时 SQLite 文件，数据目录也指到临时目录，
 * 避免和单测进程共用数据库、或者往仓库里写 data/。
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { spawn, type ChildProcess } from 'child_process';
import path from 'path';
import fs from 'fs';
import net from 'net';
import os from 'os';
import { fileURLToPath } from 'url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const rootDir = path.join(__dirname, '../..');

const logsDir = path.join(rootDir, 'logs/test-logs');
fs.mkdirSync(logsDir, { recursive: true });

const tsxBin = path.join(rootDir, 'node_modules/.bin/tsx');

async function getAvailablePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = net.createServer();
    server.listen(0, '127.0.0.1', () => {
      const port = (server.address() as net.AddressInfo).port;
      server.close(() => resolve(port));
    });
    server.on('error', reject);
  });
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function logTail(logFile: string, lines = 40): string {
  if (!fs.existsSync(logFile)) return '(日志文件不存在)';
  return fs.readFileSync(logFile, 'utf-8').trim().split('\n').slice(-lines).join('\n');
}

/** 轮询直到 fn 返回真值；超时就把日志尾巴带进错误里，方便定位 */
async function waitUntil<T>(
  what: string,
  logFile: string,
  fn: () => Promise<T | undefined>,
  timeoutMs: number
): Promise<T> {
  const deadline = Date.now() + timeoutMs;
  let lastError: unknown;
  while (Date.now() < deadline) {
    try {
      const result = await fn();
      if (result) return result;
    } catch (error: unknown) {
      lastError = error;
    }
    await sleep(500);
  }
  throw new Error(
    `等待超时: ${what}${lastError ? `（最后一次错误: ${String(lastError)}）` : ''}\n--- ${path.basename(logFile)} ---\n${logTail(logFile)}`
  );
}

async function stopProcess(child: ChildProcess | null): Promise<void> {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  await sleep(1000);
  if (child.exitCode === null && child.signalCode === null) {
    child.kill('SIGKILL');
  }
}

describe('MachineServer getMachineServer Fix', () => {
  describe('Unit Tests - Module Exports', () => {
    it('should export getMachineServer function from app.ts', async () => {
      const { getMachineServer } = await import('../../src/machine/app.js');
      expect(typeof getMachineServer).toBe('function');
    });

    it('should export MachineServer class from app.ts', async () => {
      const { MachineServer } = await import('../../src/machine/app.js');
      expect(typeof MachineServer).toBe('function');
    });

    it('should export MachineState enum from app.ts', async () => {
      const { MachineState } = await import('../../src/machine/app.js');
      expect(MachineState).toBeDefined();
      expect(MachineState.RUNNING).toBe('running');
      expect(MachineState.STOPPED).toBe('stopped');
    });

    it('should export getMachineServer from index.ts', async () => {
      const module = await import('../../src/machine/index.js');
      expect(typeof module.getMachineServer).toBe('function');
    });

    it('should have restart method on MachineServer prototype', async () => {
      const { MachineServer } = await import('../../src/machine/app.js');
      expect(typeof MachineServer.prototype.restart).toBe('function');
      expect(typeof MachineServer.prototype.stop).toBe('function');
      expect(typeof MachineServer.prototype.start).toBe('function');
    });
  });

  describe('Integration Tests - MachineServer Instance', () => {
    let managerProcess: ChildProcess | null = null;
    let machineProcess: ChildProcess | null = null;
    let managerPort: number;
    let managerGrpcPort: number;
    let machineGrpcPort: number;
    let machineProxyPort: number;
    let machineHealthPort: number;
    let machineId: string;
    let managerLogFile: string;
    let machineLogFile: string;
    let workDir: string;
    let repoDataDirExisted: boolean;

    beforeAll(async () => {
      [managerPort, managerGrpcPort, machineGrpcPort, machineProxyPort, machineHealthPort] = await Promise.all([
        getAvailablePort(),
        getAvailablePort(),
        getAvailablePort(),
        getAvailablePort(),
        getAvailablePort(),
      ]);
      machineId = `test-machine-${Date.now()}`;
      repoDataDirExisted = fs.existsSync(path.join(rootDir, 'data'));
      // os.tmpdir() 在 macOS 上是 /var/... 的符号链接，USER_DATA_DIR 之类的配置要真实路径
      workDir = fs.mkdtempSync(path.join(fs.realpathSync(os.tmpdir()), 'machine-restart-test-'));

      console.log(
        `Test ports: manager=${managerPort}, managerGrpc=${managerGrpcPort}, machineGrpc=${machineGrpcPort}, machineProxy=${machineProxyPort}`
      );
    }, 30000);

    afterAll(async () => {
      await stopProcess(machineProcess);
      await stopProcess(managerProcess);
      fs.rmSync(workDir, { recursive: true, force: true });
      // 管理端有一部分目录（上传临时目录等）固定按 <仓库>/data 算、不跟 DATA_DIR 走；
      // 只清掉这份测试自己建出来的那个，开发本机原来就有的 data/ 不动
      if (!repoDataDirExisted) {
        fs.rmSync(path.join(rootDir, 'data'), { recursive: true, force: true });
      }
    }, 15000);

    /** 子进程的环境：继承单测配置的那套（JWT_SECRET / ADMIN_PASSWORD 等），数据库和数据目录换成自己的 */
    function childEnv(extra: Record<string, string>): NodeJS.ProcessEnv {
      return {
        ...process.env,
        NODE_ENV: 'test',
        DB_TYPE: 'sqlite',
        DB_PATH: path.join(workDir, 'test.sqlite'),
        DATA_DIR: path.join(workDir, 'data'),
        USER_DATA_DIR: path.join(workDir, 'user-data'),
        ...extra,
      };
    }

    function spawnService(entry: string, env: Record<string, string>, logFile: string): ChildProcess {
      const logStream = fs.createWriteStream(logFile);
      const child = spawn(tsxBin, [entry], {
        cwd: rootDir,
        env: childEnv(env),
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      child.stdout?.pipe(logStream);
      child.stderr?.pipe(logStream);
      return child;
    }

    async function adminToken(): Promise<string> {
      const response = await fetch(`http://localhost:${managerPort}/api/auth/login`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          username: process.env.ADMIN_USERNAME || 'admin',
          password: process.env.ADMIN_PASSWORD || '',
        }),
      });
      if (!response.ok) throw new Error(`管理员登录失败: ${response.status}`);
      const body = (await response.json()) as { data?: { token?: string } };
      if (!body.data?.token) throw new Error('管理员登录响应里没有 token');
      return body.data.token;
    }

    it('should start manager server', async () => {
      managerLogFile = path.join(logsDir, `manager-${Date.now()}.log`);
      managerProcess = spawnService(
        'src/manager/server.ts',
        { PORT: String(managerPort), GRPC_PORT: String(managerGrpcPort) },
        managerLogFile
      );

      await waitUntil(
        '管理端 /health 就绪',
        managerLogFile,
        async () => {
          const response = await fetch(`http://localhost:${managerPort}/health`);
          return response.ok;
        },
        60000
      );

      console.log(`Manager started on port ${managerPort}`);
    }, 90000);

    it('should start machine server and register', async () => {
      machineLogFile = path.join(logsDir, `machine-${Date.now()}.log`);
      machineProcess = spawnService(
        'src/machine/server.ts',
        {
          MACHINE_ID: machineId,
          MACHINE_NAME: 'Test Machine',
          MANAGER_HOST: `localhost:${managerGrpcPort}`,
          MACHINE_GRPC_PORT: String(machineGrpcPort),
          PROXY_PORT: String(machineProxyPort),
          MACHINE_HEALTH_PORT: String(machineHealthPort),
        },
        machineLogFile
      );

      // 机器端起来后健康检查端口应答 /health
      await waitUntil(
        '机器端健康检查就绪',
        machineLogFile,
        async () => {
          const response = await fetch(`http://localhost:${machineHealthPort}/health`);
          return response.ok;
        },
        60000
      );
      expect(machineProcess.exitCode).toBeNull();

      // 并且已经把自己注册到管理端（管理端的机器列表里能查到这台机器）
      const registered = await waitUntil(
        '机器端注册到管理端',
        machineLogFile,
        async () => {
          const token = await adminToken();
          const response = await fetch(`http://localhost:${managerPort}/api/machines`, {
            headers: { authorization: `Bearer ${token}` },
          });
          if (!response.ok) throw new Error(`读取机器列表失败: ${response.status}`);
          const text = await response.text();
          return text.includes(machineId) ? text : undefined;
        },
        60000
      );
      expect(registered).toContain(machineId);

      console.log(`Machine started with PID ${machineProcess.pid}`);
    }, 180000);

    it('should NOT have TypeError in machine logs after startup', async () => {
      await sleep(2000);
      expect(machineProcess?.exitCode).toBeNull();

      const logContent = fs.readFileSync(machineLogFile as string, 'utf-8');

      // 当年机器端启动后报的错：this.machineServer 为 undefined 时去读 restart
      const hasTypeError = logContent.includes("Cannot read properties of undefined (reading 'restart')");
      expect(hasTypeError).toBe(false);
      expect(logContent).not.toContain('启动失败');
    });
  });
});
