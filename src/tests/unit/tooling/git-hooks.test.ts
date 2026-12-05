/**
 * TOOLING: git 钩子与 package.json scripts 的一致性
 *
 * 两类测试：
 * - 静态：读 .husky/ 下两个钩子和公共函数文件的文本，断言它们引用的脚本都存在、步骤内容符合约定（防止以后被改坏）
 * - 行为：把钩子复制到临时目录，用桩 node / pnpm 真实执行，验证"依赖缺失时跳过并提示"、"nvm PATH 回退"
 *   和"公共函数文件缺失时直接失败"
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { readFileSync, existsSync, mkdtempSync, mkdirSync, writeFileSync, rmSync, cpSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';

const REPO_ROOT = resolve(fileURLToPath(new URL('../../../../', import.meta.url)));
const HOOKS = ['pre-commit', 'pre-push'] as const;
/** 两个钩子共用的函数（hook_ensure_node_path / hook_check_deps），由钩子 source 进来 */
const HOOK_COMMON = 'hook-common.sh';

const packageJson = JSON.parse(readFileSync(join(REPO_ROOT, 'package.json'), 'utf8')) as {
  scripts: Record<string, string>;
};
const scripts = packageJson.scripts;

const hookText = (name: string): string => readFileSync(join(REPO_ROOT, '.husky', name), 'utf8');

// 只统计真正执行的命令行（去掉注释，避免注释里的 pnpm install / pnpm build 被当成调用）
const commandLines = (text: string): string[] =>
  text
    .split('\n')
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith('#'));

const pnpmTargets = (text: string): string[] =>
  commandLines(text)
    .map((line) => line.match(/^pnpm ([A-Za-z][\w:-]*)/))
    .filter((match): match is RegExpMatchArray => match !== null)
    .map((match) => match[1]);

const shellTargets = (text: string): string[] =>
  commandLines(text)
    .map((line) => line.match(/^bash (scripts\/[\w.-]+)/))
    .filter((match): match is RegExpMatchArray => match !== null)
    .map((match) => match[1]);

describe('钩子引用的脚本都存在', () => {
  it.each(HOOKS)('%s 里 pnpm 调用的脚本名都在 package.json scripts 里', (name) => {
    const targets = pnpmTargets(hookText(name));
    expect(targets.length).toBeGreaterThan(0);
    for (const target of targets) {
      const isScript = Object.hasOwn(scripts, target);
      // pnpm <name> 也可以直接跑依赖包自带的 bin（如 lint-staged）
      const isDependencyBin = existsSync(join(REPO_ROOT, 'node_modules', '.bin', target));
      expect(isScript || isDependencyBin, `package.json 的 scripts 和 node_modules/.bin 里都没有 ${target}`).toBe(true);
    }
  });

  it.each(HOOKS)('%s 里 bash 调用的脚本文件都存在', (name) => {
    for (const target of shellTargets(hookText(name))) {
      expect(existsSync(join(REPO_ROOT, target)), `缺少 ${target}`).toBe(true);
    }
  });
});

describe('typecheck 入口覆盖三套 tsconfig', () => {
  it('typecheck 串起 生产 / 测试 / 脚本 三个配置', () => {
    for (const config of ['tsconfig.json', 'tsconfig.test.json', 'tsconfig.scripts.json']) {
      expect(scripts.typecheck).toContain(`tsc --noEmit -p ${config}`);
    }
    expect(existsSync(join(REPO_ROOT, 'tsconfig.scripts.json'))).toBe(true);
  });

  it('build:check 是 typecheck 的别名', () => {
    expect(scripts['build:check']).toBe('pnpm typecheck');
  });

  it('build 与 build:emit 是同一套参数（Dockerfile 用 build:emit）', () => {
    expect(scripts['build:emit']).toBe('pnpm build');
    expect(scripts.build).toContain('tsc-alias');
  });
});

describe('钩子步骤约定', () => {
  it('pre-commit 不再跑 pnpm build，改为 pnpm typecheck', () => {
    const targets = pnpmTargets(hookText('pre-commit'));
    expect(targets).not.toContain('build');
    expect(targets).toContain('typecheck');
    expect(targets).toContain('lint-staged');
  });

  it('pre-push 的顺序是 lint → typecheck → test:unit', () => {
    const targets = pnpmTargets(hookText('pre-push'));
    expect(targets).not.toContain('build');
    const order = ['lint', 'typecheck', 'test:unit'].map((t) => targets.indexOf(t));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it.each(HOOKS)('%s 保留 4 个数量门禁脚本中的约定项，且有 shebang 和 FAILED 汇总', (name) => {
    const text = hookText(name);
    expect(text.startsWith('#!/bin/sh\n')).toBe(true);
    expect(shellTargets(text)).toEqual(
      name === 'pre-commit'
        ? [
            'scripts/check-type-safety.sh',
            'scripts/check-non-null-assertions.sh',
            'scripts/check-ts-ignore.sh',
            'scripts/check-empty-catch.sh',
          ]
        : ['scripts/check-type-safety.sh']
    );
    expect(text).toContain('FAILED=0');
    expect(text).toMatch(/if \[ "\$FAILED" -ne 0 \]; then/);
    // set -e 会让任何一步失败直接退出，跳过末尾的 FAILED 汇总
    expect(commandLines(text)).not.toContain('set -e');
  });

  it('CI 的类型检查步骤跑的是 typecheck 而不是 build', () => {
    const ci = readFileSync(join(REPO_ROOT, '.github/workflows/code-quality.yml'), 'utf8');
    expect(ci).toContain('pnpm typecheck');
    expect(ci).not.toContain('pnpm build');
  });

  it.each(HOOKS)('%s 从 hook-common.sh 加载公共函数，自己不再定义', (name) => {
    const text = hookText(name);
    // 公共函数在加载失败时会 command not found；钩子必须先检查文件存在并直接失败，不能落到跳过分支
    const guardIndex = text.indexOf('if [ ! -f "$HOOK_DIR/hook-common.sh" ]; then');
    const sourceIndex = text.indexOf('. "$HOOK_DIR/hook-common.sh"');
    expect(guardIndex).toBeGreaterThan(-1);
    expect(sourceIndex).toBeGreaterThan(guardIndex);
    expect(text.slice(guardIndex, sourceIndex)).toContain('exit 1');
    expect(text).not.toMatch(/^hook_\w+\(\) \{/m);
  });

  it('hook-common.sh 定义了两个钩子共用的函数', () => {
    const common = hookText(HOOK_COMMON);
    expect(common).toMatch(/^hook_ensure_node_path\(\) \{/m);
    expect(common).toMatch(/^hook_check_deps\(\) \{/m);
  });
});

// ========================================
// 行为测试：在临时"仓库"里真实执行钩子
// ========================================

let tmpRoot: string;

beforeAll(() => {
  tmpRoot = mkdtempSync(join(process.env.TMPDIR || '/tmp', 'husky-tooling-'));
});

/**
 * 搭一个最小仓库：只有钩子、公共函数文件、门禁脚本和空 src/。
 * deps 控制 node / pnpm / node_modules 是否"装了"；stubPnpm 记录被调用的脚本名；
 * withoutCommon 模拟只拷了钩子、没带上 hook-common.sh 的情况。
 */
function makeRepo(
  id: string,
  hook: string,
  deps: { bin: string | null; nodeModules: boolean; nvmrc?: string },
  options: { withoutCommon?: boolean } = {}
): Repo {
  const dir = join(tmpRoot, id);
  const home = join(dir, 'home');
  mkdirSync(home, { recursive: true });
  const repo = join(home, 'repo');
  mkdirSync(join(repo, 'src'), { recursive: true });
  mkdirSync(join(repo, '.husky'));
  cpSync(join(REPO_ROOT, '.husky', hook), join(repo, '.husky', hook));
  if (!options.withoutCommon) {
    cpSync(join(REPO_ROOT, '.husky', HOOK_COMMON), join(repo, '.husky', HOOK_COMMON));
  }
  cpSync(join(REPO_ROOT, 'scripts'), join(repo, 'scripts'), {
    recursive: true,
    filter: (src) => !src.endsWith('.ts') && !src.endsWith('.mjs') && !src.endsWith('.js'),
  });
  if (deps.nvmrc) {
    writeFileSync(join(repo, '.nvmrc'), deps.nvmrc);
  }
  if (deps.nodeModules) {
    mkdirSync(join(repo, 'node_modules'));
  }
  if (deps.bin) {
    // 钩子只认 <nvm>/versions/node/<版本>/bin 下的 node 和 pnpm
    const bin = join(home, '.nvm', 'versions', 'node', deps.bin, 'bin');
    mkdirSync(bin, { recursive: true });
    const calls = join(dir, 'pnpm-calls.log');
    writeFileSync(join(bin, 'node'), '#!/bin/sh\nexit 0\n', { mode: 0o755 });
    // 桩 pnpm：记录被调用的脚本名；typecheck 之外的都当成功，typecheck 可通过环境变量让它失败
    writeFileSync(
      join(bin, 'pnpm'),
      [
        '#!/bin/sh',
        `echo "$1" >> "${calls}"`,
        '[ "$1" = "typecheck" ] && [ -n "$FAKE_TYPECHECK_FAIL" ] && exit 1',
        'exit 0',
        '',
      ].join('\n'),
      { mode: 0o755 }
    );
  }
  return { repo, home, calls: deps.bin ? join(dir, 'pnpm-calls.log') : null };
}

function runHook(repo: Repo, name: string, env: Record<string, string> = {}) {
  // -e 与 husky 的真实执行方式一致（.husky/_/h 里是 sh -e <钩子>）：任何一步意外失败都会直接退出
  return spawnSync('sh', ['-e', join('.husky', name)], {
    cwd: repo.repo,
    // 模拟 git 从图形界面被调用：PATH 里只有系统目录，也没有 NVM_DIR
    env: {
      HOME: repo.home,
      PATH: '/usr/bin:/bin',
      FAKE_TYPECHECK_FAIL: '',
      ...env,
    },
    encoding: 'utf8',
    timeout: 120000,
  });
}

interface Repo {
  repo: string;
  home: string;
  calls: string | null;
}

describe('钩子在依赖缺失时的行为', () => {
  it('pre-commit：找不到 node / pnpm 时提示并跳过，不把提交卡死', () => {
    const repo = makeRepo('no-deps', 'pre-commit', { bin: null, nodeModules: false });
    const result = runHook(repo, 'pre-commit');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).not.toMatch(/not found/);
    expect(result.stdout).toContain('未找到 pnpm / node，已跳过 lint-staged');
    expect(result.stdout).toContain('Pre-commit 已跳过');
    expect(result.stdout).toContain('✅ Pre-commit 检查通过');
  });

  it('pre-push：找不到 node / pnpm 时提示、跳过依赖步骤，数量门禁照常执行', () => {
    const repo = makeRepo('no-deps-push', 'pre-push', { bin: null, nodeModules: false });
    const result = runHook(repo, 'pre-push');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stderr).not.toMatch(/not found/);
    expect(result.stdout).toContain('Pre-push 已跳过');
    expect(result.stdout).toContain('lint typecheck test:unit');
    expect(result.stdout).toContain('类型安全检查');
    expect(result.stdout).toContain('✅ Pre-push 检查通过');
  });

  it('有 node / pnpm 但没装 node_modules 时，走的是"依赖未安装"提示', () => {
    const repo = makeRepo('no-modules', 'pre-commit', { bin: 'v20.0.0', nodeModules: false, nvmrc: '20' });
    const result = runHook(repo, 'pre-commit');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('依赖未安装');
    expect(result.stdout).not.toContain('未找到 pnpm / node');
  });

  it.each(HOOKS)('%s 缺少 hook-common.sh 时直接失败，不会把检查悄悄跳过', (name) => {
    const repo = makeRepo(`no-common-${name}`, name, { bin: null, nodeModules: false }, { withoutCommon: true });
    const result = runHook(repo, name);
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('找不到');
    expect(result.stdout).toContain('hook-common.sh');
    expect(result.stdout).not.toMatch(/✅/);
  });
});

describe('钩子的 nvm PATH 回退', () => {
  it('PATH 里只有系统目录时，按 .nvmrc 找到 node 并照常执行', () => {
    const repo = makeRepo('nvm-ok', 'pre-commit', { bin: 'v20.19.6', nodeModules: true, nvmrc: '20' });
    const result = runHook(repo, 'pre-commit');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).not.toContain('已跳过');
    expect(result.stdout).toContain('✅ Pre-commit 检查通过');
    expect(readFileSync(repo.calls!, 'utf8').trim().split('\n')).toEqual(['lint-staged', 'typecheck']);
  });

  it('pre-push 的步骤顺序为 lint → typecheck → test:unit，且不再调用 build', () => {
    const repo = makeRepo('nvm-ok-push', 'pre-push', { bin: 'v20.19.6', nodeModules: true, nvmrc: '20' });
    const result = runHook(repo, 'pre-push');
    expect(result.status, result.stderr).toBe(0);
    expect(readFileSync(repo.calls!, 'utf8').trim().split('\n')).toEqual(['lint', 'typecheck', 'test:unit']);
  });

  it('typecheck 失败时钩子以非 0 退出并打印 FAILED 汇总', () => {
    const repo = makeRepo('fail', 'pre-commit', { bin: 'v20.0.0', nodeModules: true, nvmrc: '20' });
    const result = runHook(repo, 'pre-commit', { FAKE_TYPECHECK_FAIL: '1' });
    expect(result.status).toBe(1);
    expect(result.stdout).toContain('❌ Pre-commit 检查失败');
  });

  it('没有 .nvmrc 时回退到最高的、同时带 node 和 pnpm 的版本', () => {
    const repo = makeRepo('nvm-highest', 'pre-commit', { bin: 'v22.0.0', nodeModules: true });
    const result = runHook(repo, 'pre-commit');
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).not.toContain('已跳过');
  });

  it('nvm 目录不存在时不报错，走跳过提示', () => {
    const repo = makeRepo('nvm-missing', 'pre-commit', { bin: null, nodeModules: false });
    const result = runHook(repo, 'pre-commit', { NVM_DIR: join(repo.home, 'nope') });
    expect(result.status, result.stderr).toBe(0);
    expect(result.stdout).toContain('未找到 pnpm / node');
  });
});

afterAll(() => {
  rmSync(tmpRoot, { recursive: true, force: true });
});
