import { describe, it, expect } from 'vitest';
import { spawn } from 'child_process';
import * as path from 'path';

/**
 * 页面辅助脚本靠 Function.prototype.toString() 变成字符串，再经 CDP 送进页面。
 * tsx（dev:machine / start:machine 用的就是它）会给函数源码塞 `__name(fn, "name")` 包装来保留函数名；
 * 页面里没有这个函数，初始化脚本一跑就是 ReferenceError，
 * webdriver 隐藏、deviceMemory 上限这些覆盖全部失效。
 *
 * vitest 自己的转译不一定加这个包装，所以这里用子进程在真实的 tsx 下把脚本取出来，
 * 放进一个"页面里有的全局都有、唯独没有 __name"的环境里执行：
 * 脚本自己补了空实现就能跑过，没补就抛错。
 */
const ROOT = path.resolve(__dirname, '../../../..');
const TSX_LOADER = path.join(ROOT, 'node_modules/tsx/dist/loader.mjs');

const CHECK_SCRIPT = `
  import vm from 'node:vm';
  const pageInit = await import('./src/machine/page-init-scripts.ts');
  const { buildPageHelperScripts, focusinListenerScript, currentPagePatches } = pageInit;

  // 页面环境桩：任何全局标识符、任何属性都拿到这个代理（调用 / new / 赋值都不报错）
  const anything = new Proxy(function () {}, {
    get: (_target, prop) => (prop === Symbol.toPrimitive ? () => '' : anything),
    apply: () => anything,
    construct: () => anything,
    set: () => true,
  });
  // 全局对象：除了 __name，别的名字都有；__name 只有脚本自己赋值（globalThis.__name ??= ...）之后才有
  const store = {};
  const sandbox = new Proxy(store, {
    has: () => true,
    get: (target, prop) => {
      if (prop === '__name') return target.__name;
      if (prop === 'globalThis') return sandbox;
      if (prop === Symbol.unscopables) return undefined;
      return anything;
    },
    set: (target, prop, value) => {
      target[prop] = value;
      return true;
    },
  });
  const page = vm.createContext(sandbox);

  const scripts = [
    ['focusinListenerScript', focusinListenerScript('s')],
    ...buildPageHelperScripts('s', { remoteCursor: true }).map((source, index) => ['helper[' + index + ']', source]),
    ...buildPageHelperScripts('s', { remoteCursor: false }).slice(0, 1).map((source) => ['helper.cursorOff', source]),
    ...(typeof currentPagePatches === 'function' ? currentPagePatches() : []).map(([name, source]) => [
      'patch:' + name,
      source,
    ]),
  ];

  const results = scripts.map(([name, source]) => {
    try {
      vm.runInContext(source, page);
      return { name, ok: true, length: source.length };
    } catch (error) {
      return { name, ok: false, error: String(error), length: source.length };
    }
  });

  process.stdout.write(JSON.stringify(results));
  // logger 模块带着 pino 的后台线程，不主动退的话进程不会结束
  process.exit(0);
`;

type CheckResult = { name: string; ok: boolean; error?: string; length: number };

function checkHelperScriptsUnderTsx(): Promise<CheckResult[]> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, ['--import', TSX_LOADER, '--input-type=module', '-e', CHECK_SCRIPT], {
      cwd: ROOT,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let stdout = '';
    let stderr = '';
    child.stdout.on('data', (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on('data', (chunk) => {
      stderr += chunk.toString();
    });
    child.on('error', reject);
    child.on('close', (code) => {
      if (code !== 0) {
        reject(new Error(`tsx 子进程退出码 ${code}:\n${stderr}`));
        return;
      }
      try {
        resolve(JSON.parse(stdout) as CheckResult[]);
      } catch {
        reject(new Error(`tsx 子进程的输出不是 JSON:\n${stdout}\n${stderr}`));
      }
    });
  });
}

describe('页面辅助脚本在 tsx 下能照常执行', () => {
  it('脚本里即使带了打包器的 __name 包装，也不会在页面里抛错', async () => {
    const results = await checkHelperScriptsUnderTsx();

    for (const result of results) {
      expect(result, `${result.name}: ${result.error ?? ''}`).toMatchObject({ ok: true });
      expect(result.length, result.name).toBeGreaterThan(20);
    }
    // 焦点监听 1 份 + 辅助脚本 9 份 + 光标关闭 1 份 + 当前文档补丁 4 份
    expect(results.map((result) => result.name)).toEqual([
      'focusinListenerScript',
      ...Array.from({ length: 9 }, (_value, index) => `helper[${index}]`),
      'helper.cursorOff',
      'patch:clipboard interceptor',
      'patch:mediaDevices fallback',
      'patch:outer dimensions',
      'patch:chrome.runtime stub',
    ]);
  });
});
