import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';

// npm script（pnpm test）保证 cwd 是 admin-ui 包根；vitest 里 import.meta.url 不是 file 协议，不能用 fileURLToPath 推路径
const PKG_ROOT = process.cwd();
const SCRIPT = path.join(PKG_ROOT, 'scripts', 'check-boundaries.mjs');

function makeSrc(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'pus-boundaries-'));
}

function write(srcRoot: string, rel: string, content: string): void {
  const full = path.join(srcRoot, ...rel.split('/'));
  fs.mkdirSync(path.dirname(full), { recursive: true });
  fs.writeFileSync(full, content, 'utf8');
}

function run(srcRoot: string): { status: number; output: string } {
  try {
    const stdout = execFileSync(process.execPath, [SCRIPT], {
      cwd: PKG_ROOT,
      env: { ...process.env, ADMIN_UI_SRC_ROOT: srcRoot },
      encoding: 'utf8',
    });
    return { status: 0, output: stdout };
  } catch (error) {
    const err = error as { status?: number; stdout?: string; stderr?: string };
    return { status: err.status ?? -1, output: `${err.stdout ?? ''}${err.stderr ?? ''}` };
  }
}

const tempDirs: string[] = [];

function withTempSrc(rel: string, content: string): { src: string } {
  const src = makeSrc();
  tempDirs.push(src);
  write(src, rel, content);
  return { src };
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
  }
});

type RunResult = { status: number; output: string; files: string[] };

/**
 * 把一组样例各写成一个文件，放进同一个临时目录，只起一个子进程；返回的 files 和 snippets 一一对应。
 * 每起一个子进程都要重新加载一次 typescript，能合批的就合批：一条样例一个子进程的话，这份自测要起 46 个子进程，
 * 全量跑的时候光这个文件就占一分多钟。
 * 同一个路径出现多次时给文件名加序号（A.tsx、A.2.tsx、A.3.tsx）：目录和扩展名不变，
 * 区域、放行清单、结构规则的判断也就不变。
 */
function runSnippets(snippets: readonly { rel: string; content: string }[]): RunResult {
  const src = makeSrc();
  tempDirs.push(src);
  const used = new Map<string, number>();
  const files = snippets.map((snippet) => {
    const count = (used.get(snippet.rel) ?? 0) + 1;
    used.set(snippet.rel, count);
    const file = count === 1 ? snippet.rel : snippet.rel.replace(/(\.[jt]sx?)$/, `.${count}$1`);
    write(src, file, snippet.content);
    return file;
  });
  return { ...run(src), files };
}

// 06 第 14.4 节的坏样例清单：每一条都必须被脚本拦下，输出里带对应的规则名。
// emoji 那条的字符在测试里用 String.fromCodePoint 生成，源码里不直接写。
const BAD_SAMPLES: { name: string; rel: string; content: string; rules: string[] }[] = [
  {
    name: '业务域引别的业务域的 api.ts',
    rel: 'features/users/components/A.tsx',
    content: "import { useSessionList } from '@/features/sessions/api';\n",
    rules: ['R-依赖方向'],
  },
  {
    name: '业务域引 layouts',
    rel: 'features/users/components/A.tsx',
    content: "import { AppShell } from '@/layouts/AppShell';\n",
    rules: ['R-依赖方向'],
  },
  {
    name: 'shared 引业务域',
    rel: 'components/shared/A.tsx',
    content: "import { userColumns } from '@/features/users/constants';\n",
    rules: ['R-依赖方向'],
  },
  {
    name: 'lib 引业务域',
    rel: 'lib/a.ts',
    content: "import { x } from '@/features/users/utils';\n",
    rules: ['R-依赖方向'],
  },
  {
    name: 'layouts 引业务域 api',
    rel: 'layouts/AppTopbar.tsx',
    content: "import { useUserList } from '@/features/users/api';\n",
    rules: ['R-依赖方向'],
  },
  {
    name: 'layouts 引业务域 index（当前用户应走 @/api/queries）',
    rel: 'layouts/AppTopbar.tsx',
    content: "import { useCurrentUser } from '@/features/auth';\n",
    rules: ['R-依赖方向'],
  },
  {
    name: 'ui 引 lib 里 utils 以外的文件',
    rel: 'components/ui/button.tsx',
    content: "import { useTheme } from '@/lib/use-theme';\n",
    rules: ['R-依赖方向'],
  },
  {
    name: '业务域里相对路径跨出域目录',
    rel: 'features/users/components/A.tsx',
    content: "import { Button } from '../../components/ui/button';\n",
    rules: ['R-相对路径'],
  },
  {
    name: 'app/** 里相对路径跨出 app/',
    rel: 'app/App.tsx',
    content: "import { createAppRouter } from '../router';\n",
    rules: ['R-相对路径'],
  },
  {
    name: 'test/** 里相对路径跨出 test/',
    rel: 'test/render.tsx',
    content: "import { cn } from '../lib/utils';\n",
    rules: ['R-相对路径'],
  },
  {
    name: '组件里原生 fetch 调 /api/',
    rel: 'features/users/components/UsersPage.tsx',
    content: "fetch('/api/admin/users');\n",
    rules: ['R-/api/字面量', 'R-fetch'],
  },
  {
    name: '组件里 client 调用',
    rel: 'features/users/components/UsersPage.tsx',
    content: "client.GET('/api/admin/users');\n",
    rules: ['R-client调用', 'R-/api/字面量'],
  },
  {
    name: 'dangerouslySetInnerHTML',
    rel: 'features/users/components/UsersPage.tsx',
    content: '<div dangerouslySetInnerHTML={{ __html: x }} />\n',
    rules: ['R-HTML'],
  },
  {
    name: '原生 alert',
    rel: 'features/users/components/UsersPage.tsx',
    content: "window.alert('x');\n",
    rules: ['R-原生弹窗'],
  },
  {
    name: '直接用 localStorage',
    rel: 'features/users/components/UsersPage.tsx',
    content: "window.localStorage.getItem('x');\n",
    rules: ['R-storage'],
  },
  {
    name: 'window.location.href 跳转',
    rel: 'features/users/components/UsersPage.tsx',
    content: "window.location.href = '/x';\n",
    rules: ['R-location'],
  },
  {
    name: '写死 /console 前缀',
    rel: 'features/users/components/UsersPage.tsx',
    content: "navigate('/console/users');\n",
    rules: ['R-写死前缀'],
  },
  {
    name: '写死查看器地址',
    rel: 'features/users/components/UsersPage.tsx',
    content: "window.open('/chrome-viewer/index.html');\n",
    rules: ['R-查看器地址'],
  },
  {
    name: 'eval',
    rel: 'features/users/utils.ts',
    content: "const n = eval('1 + 1');\n",
    rules: ['R-eval'],
  },
  {
    name: 'document.write',
    rel: 'features/users/components/UsersPage.tsx',
    content: "document.write('<p>x</p>');\n",
    rules: ['R-document.write'],
  },
  {
    name: '直接写 innerHTML',
    rel: 'features/users/components/UsersPage.tsx',
    content: "ref.current.innerHTML = '<b>x</b>';\n",
    rules: ['R-innerHTML'],
  },
  {
    name: '@ts-expect-error',
    rel: 'features/users/components/UsersPage.tsx',
    content: '// @ts-expect-error\n',
    rules: ['R-ts-ignore'],
  },
  {
    name: 'emoji 字符',
    rel: 'features/users/utils.ts',
    content: `const emoji = '${String.fromCodePoint(0x1f600)}';\n`,
    rules: ['R-emoji'],
  },
  {
    name: 'XMLHttpRequest 出现在业务域',
    rel: 'features/files/components/A.tsx',
    content: 'new XMLHttpRequest();\n',
    rules: ['R-XHR'],
  },
  {
    name: '原生 fetch 调外部地址',
    rel: 'features/users/components/A.tsx',
    content: "fetch('/x');\n",
    rules: ['R-fetch'],
  },
  {
    name: 'lib 里整页刷新（只允许 lib/reload.ts）',
    rel: 'lib/a.ts',
    content: 'window.location.reload();\n',
    rules: ['R-location'],
  },
  {
    name: '读 window.location.origin（只允许 lib/utils.ts）',
    rel: 'features/users/utils.ts',
    content: 'window.location.origin;\n',
    rules: ['R-location'],
  },
  {
    name: 'eslint-disable',
    rel: 'features/users/components/UsersPage.tsx',
    content: '// eslint-disable-next-line\n',
    rules: ['R-eslint-disable'],
  },
  {
    name: 'as unknown as',
    rel: 'features/users/api.ts',
    content: 'x as unknown as Y;\n',
    rules: ['R-as-unknown'],
  },
  {
    name: '业务域顶层出现固定清单以外的文件名',
    rel: 'features/users/Foo.tsx',
    content: 'export const x = 1;\n',
    rules: ['R-feature-文件名'],
  },
  {
    name: '业务域里出现 components/ 与 __tests__/ 以外的子目录',
    rel: 'features/users/hooks/useThing.ts',
    content: 'export const x = 1;\n',
    rules: ['R-feature-结构'],
  },
  {
    name: '组件文件超过 300 行',
    rel: 'features/users/components/Big.tsx',
    content: Array.from({ length: 301 }, (_, index) => `const value${index} = ${index};`).join('\n') + '\n',
    rules: ['R-文件行数'],
  },
];

describe('坏样例（06 第 14.4 节的清单）', () => {
  // 全部写进同一个临时目录、只起一个子进程；每条样例占一个文件，按「文件:行号 [规则]」逐条对。
  // 样例要报的位置都在第 1 行（R-文件行数、R-feature-文件名、R-feature-结构 也报在第 1 行）。
  let result: RunResult;
  beforeAll(() => {
    result = runSnippets(BAD_SAMPLES);
  });

  it('整批写进去，退出码是 1', () => {
    expect(result.status, result.output).toBe(1);
  });

  for (const [index, sample] of BAD_SAMPLES.entries()) {
    describe(sample.name, () => {
      it(`被拦下（${sample.rules.join('、')}），输出里有「文件:行号 [规则]」`, () => {
        const file = result.files[index];
        for (const rule of sample.rules) {
          expect(result.output, `${file} 应命中 ${rule}`).toContain(`${file}:1 [${rule}]`);
        }
      });
    });
  }
});

// 01 第 8.1 节、A0 第 0.2 节的示例都把 paths['/api/…'] 写在 types.ts 里：那是类型索引，不是运行时请求。
// 放行的只有 features/<域>/types.ts 这一个文件；运行时调用仍然由 R-client调用 管。
describe('R-/api/字面量 放行 features/<域>/types.ts', () => {
  it("types.ts 里写 paths['/api/users']… 不报", () => {
    const { src } = withTempSrc(
      'features/users/types.ts',
      [
        "import type { paths } from '@/api/schema';",
        '',
        "export type UserListResponse = paths['/api/users']['get']['responses'][200]['content']['application/json'];",
        "export type UserListItem = UserListResponse['data']['items'][number];",
      ].join('\n')
    );
    const result = run(src);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('边界检查通过');
  });

  it("types.ts 里 client.GET('/api/x') 仍被 R-client调用 报（/api/ 字面量本身不报）；constants.ts、子目录里的 types.ts 出现 '/api/x' 仍被 R-/api/字面量 报", () => {
    const result = runSnippets([
      { rel: 'features/users/types.ts', content: "export const data = client.GET('/api/x');\n" },
      { rel: 'features/users/constants.ts', content: "export const X = '/api/x';\n" },
      { rel: 'features/users/components/types.ts', content: "export const X = '/api/x';\n" },
    ]);
    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain('features/users/types.ts:1 [R-client调用]');
    expect(result.output).not.toContain('features/users/types.ts:1 [R-/api/字面量]');
    expect(result.output).toContain('features/users/constants.ts:1 [R-/api/字面量]');
    expect(result.output).toContain('features/users/components/types.ts:1 [R-/api/字面量]');
  });
});

// R-storage、R-fetch 看语法树：只有代码里的真实引用才算，文字里的同名词不算。下面每一条都是一个文件的全部内容，
// 文件都放在业务域里（两条规则都不放行的位置）；要报的样例带上应该出现在输出里的行号。
type Snippet = { name: string; rel: string; content: string; line?: number };

// 文字里的同名词：字符串字面量、模板字符串、注释、对象字面量的键、['localStorage'] 这种属性名、类型里的字段名
const STORAGE_TEXT_SNIPPETS: Snippet[] = [
  {
    name: '字符串字面量',
    rel: 'features/users/utils.ts',
    content:
      "const STORAGE_NAME = 'localStorage';\nexport const READ_ME = 'see sessionStorage docs';\nexport const NAME = STORAGE_NAME;\n",
  },
  {
    name: '模板字符串的文字部分',
    rel: 'features/logs/utils.ts',
    content: 'export const HINT = `保存在 localStorage 和 sessionStorage 里`;\n',
  },
  {
    name: '行注释',
    rel: 'features/logs/constants.ts',
    content: '// 不要直接用 localStorage，也不要读 sessionStorage\nexport const PAGE_SIZE = 20;\n',
  },
  {
    name: 'JSDoc 注释',
    rel: 'features/credits/constants.ts',
    content: '/** 直接调 localStorage.getItem() 会绕过 @/lib/storage */\nexport const PAGE_SIZE = 20;\n',
  },
  {
    name: '对象字面量的键',
    rel: 'features/sessions/utils.ts',
    content:
      'const SENSITIVE_KEYS = { cookies: true, localStorage: true, sessionStorage: true };\nexport const KEYS = SENSITIVE_KEYS;\n',
  },
  {
    name: "['localStorage'] 这种属性名",
    rel: 'features/sessions/constants.ts',
    content: [
      'const options: Record<string, unknown> = {};',
      "export const VALUE = options['localStorage'];",
      'export const HAS = Object.hasOwn(options, `sessionStorage`);',
    ].join('\n'),
  },
  {
    name: '类型里的字段名',
    rel: 'features/sessions/types.ts',
    content: [
      'export type SessionOptions = {',
      '  cookies?: unknown;',
      '  localStorage?: unknown;',
      '  sessionStorage?: unknown;',
      '};',
    ].join('\n'),
  },
];

const FETCH_TEXT_SNIPPETS: Snippet[] = [
  {
    name: '行注释',
    rel: 'features/users/utils.ts',
    content: "// 不要在组件里 fetch('/x')\nexport const A = 1;\n",
  },
  {
    name: '模板字符串里的代码示例文字',
    rel: 'features/playground/utils.ts',
    content:
      "const URL = 'https://console.example.com/sessions';\nexport const LINE = `const res = await fetch('${URL}', {`;\n",
  },
  {
    name: '对象字面量的键',
    rel: 'features/logs/utils.ts',
    content:
      'const DEPS = { fetch: () => 1 };\nconst OBJ = {\n  fetch() {\n    return 2;\n  },\n};\nexport const X = [DEPS, OBJ];\n',
  },
  {
    name: "x['fetch'](…) 这种属性名",
    rel: 'features/logs/constants.ts',
    content: "const OBJ: Record<string, () => number> = {};\nexport const N = OBJ['fetch']();\n",
  },
];

// 代码里的引用，每个文件正好报一处。跨行写法、调用前夹注释、可选调用、转义过的标识符是逐行正则看不到、
// 语法树看得到的情况；最后一行样例说明同一行出现两次只报一次。
const STORAGE_CODE_SNIPPETS: Snippet[] = [
  {
    name: 'localStorage.getItem',
    rel: 'features/users/utils.ts',
    content: "export const READ = () => localStorage.getItem('x');\n",
    line: 1,
  },
  {
    name: 'const x = sessionStorage',
    rel: 'features/users/constants.ts',
    content: 'export const X = sessionStorage;\n',
    line: 1,
  },
  {
    name: 'window.localStorage',
    rel: 'features/logs/utils.ts',
    content: "window.localStorage.getItem('x');\n",
    line: 1,
  },
  {
    name: '简写属性 { localStorage }',
    rel: 'features/logs/constants.ts',
    content: 'export const O = { localStorage };\n',
    line: 1,
  },
  { name: '跨行写法', rel: 'features/credits/utils.ts', content: "localStorage\n  .setItem('a', 'b');\n", line: 1 },
  {
    name: '转义过的标识符',
    rel: 'features/credits/constants.ts',
    content: "l\\u006FcalStorage.getItem('x');\n",
    line: 1,
  },
  {
    name: '第 3 行才出现',
    rel: 'features/storage/utils.ts',
    content: 'const A = 1;\nconst B = 2;\nexport const C = sessionStorage.length;\n',
    line: 3,
  },
  {
    name: 'class extends 后面的表达式',
    rel: 'features/storage/constants.ts',
    content: 'class A extends createStore(localStorage) {}\n',
    line: 1,
  },
  {
    name: '同一行出现两次，只报一次',
    rel: 'features/machines/constants.ts',
    content: "export const COPY = () => localStorage.setItem('k', localStorage.getItem('k') ?? '');\n",
    line: 1,
  },
];

const FETCH_CODE_SNIPPETS: Snippet[] = [
  { name: "fetch('/x')", rel: 'features/users/utils.ts', content: "fetch('/x');\n", line: 1 },
  { name: 'window.fetch', rel: 'features/users/constants.ts', content: "window.fetch('/x');\n", line: 1 },
  { name: 'globalThis.fetch', rel: 'features/logs/utils.ts', content: "globalThis.fetch('/x');\n", line: 1 },
  { name: '其它对象上的 fetch 调用', rel: 'features/logs/constants.ts', content: "OBJ.fetch('/x');\n", line: 1 },
  { name: '跨行写法', rel: 'features/credits/utils.ts', content: "fetch\n  ('/x');\n", line: 1 },
  {
    name: '调用前夹一段注释',
    rel: 'features/credits/constants.ts',
    content: "fetch /* 原生请求 */ ('/x');\n",
    line: 1,
  },
  { name: '可选调用 fetch?.()', rel: 'features/storage/utils.ts', content: "fetch?.('/x');\n", line: 1 },
  { name: '转义过的标识符', rel: 'features/storage/constants.ts', content: "\\u0066etch('/x');\n", line: 1 },
  {
    name: '第 1 行字符串里的 fetch( 不算，第 2 行真的调用才报',
    rel: 'features/machines/utils.ts',
    content: "const DOC = \"call fetch('/x') yourself\";\nconst RES = fetch('/x');\n",
    line: 2,
  },
];

describe('R-storage / R-fetch 只看语法树里的真实引用', () => {
  it.each<[string, Snippet[]]>([
    ['R-storage', STORAGE_TEXT_SNIPPETS],
    ['R-fetch', FETCH_TEXT_SNIPPETS],
  ])('%s：文字里的同名词不算', (_rule, snippets) => {
    const result = runSnippets(snippets);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('边界检查通过');
  });

  it.each<[string, Snippet[]]>([
    ['R-storage', STORAGE_CODE_SNIPPETS],
    ['R-fetch', FETCH_CODE_SNIPPETS],
  ])('%s：代码里的引用都报，行号对得上，每个文件只报一次', (rule, snippets) => {
    const result = runSnippets(snippets);
    expect(result.status, result.output).toBe(1);
    for (const snippet of snippets) {
      expect(result.output, snippet.name).toContain(`${snippet.rel}:${snippet.line} [${rule}]`);
    }
    expect(result.output.match(new RegExp(`\\[${rule}\\]`, 'g'))?.length, result.output).toBe(snippets.length);
  });
});

describe('文件不是合法的 TypeScript 时报错，不静默放行', () => {
  it('坏的 .ts、坏的 .tsx、没闭合的模板字符串都记 R-解析失败，退出码 1，不打印「通过」', () => {
    const result = runSnippets([
      { rel: 'features/logs/utils.ts', content: 'export function broken( {\n' },
      { rel: 'features/users/components/Broken.tsx', content: 'export const Broken = () => <div><span></div>;\n' },
      // 模板字符串没闭合：fetch( 落在一段没解析完的文字里，不能因为「看起来在字符串里」而放行
      { rel: 'features/sessions/utils.ts', content: "export const A = `fetch('/x')\n" },
    ]);
    expect(result.status, result.output).toBe(1);
    expect(result.output).toContain('features/logs/utils.ts:2 [R-解析失败]');
    expect(result.output).toContain('features/users/components/Broken.tsx:1 [R-解析失败]');
    expect(result.output).toContain('features/sessions/utils.ts:2 [R-解析失败]');
    expect(result.output).not.toContain('边界检查通过');
  });

  it('写坏的 JSDoc 只是注释，不算解析失败', () => {
    const { src } = withTempSrc('features/users/utils.ts', '/** @type {{ */\nexport const A = 1;\n');
    const result = run(src);
    expect(result.status, result.output).toBe(0);
  });
});

describe('合法样例整体通过', () => {
  it('auth 域全部文件 + 外壳 + 共享组件 + lib/api 合法出处 + 测试文件，退出码 0', () => {
    const src = makeSrc();
    tempDirs.push(src);

    // 白名单比较依赖磁盘上真实存在的文件：lib/utils.ts、app/nav.ts 必须先建出来（06 第 14.4 节末尾）
    write(
      src,
      'lib/utils.ts',
      [
        "import { clsx, type ClassValue } from 'clsx';",
        "import { twMerge } from 'tailwind-merge';",
        '',
        'export function cn(...inputs: ClassValue[]): string {',
        '  return twMerge(clsx(inputs));',
        '}',
        '',
        'export function absoluteUrl(path: string): string {',
        '  return new URL(path, window.location.origin).href;',
        '}',
      ].join('\n')
    );
    write(
      src,
      'app/nav.ts',
      [
        "import type { LucideIcon } from 'lucide-react';",
        "import { Gauge } from 'lucide-react';",
        '',
        'export type NavItem = { label: string; to: string; icon: LucideIcon };',
        '',
        "export const NAV_ITEMS: readonly NavItem[] = [{ label: '仪表盘', to: '/dashboard', icon: Gauge }];",
      ].join('\n')
    );
    write(
      src,
      'test/render.tsx',
      "import { render } from '@testing-library/react';\n\nexport function renderWithApp() {\n  return render(null);\n}\n"
    );

    // features/auth（06 第 9 节）
    write(
      src,
      'features/auth/index.ts',
      "export { authRoutes } from './routes';\nexport { HomeRedirect, RequireAdmin, RequireAuth } from './components/guards';\n"
    );
    write(
      src,
      'features/auth/routes.tsx',
      [
        "import type { RouteObject } from 'react-router-dom';",
        '',
        'export const authRoutes: RouteObject[] = [',
        '  {',
        '    index: true,',
        "    handle: { title: '登录' },",
        "    lazy: async () => ({ Component: (await import('./components/LoginPage')).default }),",
        '  },',
        '];',
      ].join('\n')
    );
    write(
      src,
      'features/auth/schemas.ts',
      [
        "import { z } from 'zod';",
        '',
        'export const loginFormSchema = z.object({',
        "  username: z.string().trim().min(1, '请输入用户名').max(50, '用户名不能超过 50 个字符'),",
        "  password: z.string().min(1, '请输入密码'),",
        '});',
        '',
      ].join('\n')
    );
    write(
      src,
      'features/auth/utils.ts',
      [
        "const LOGIN_PATH = '/login';",
        '',
        'export function safeReturnTo(value: unknown): string | null {',
        "  if (typeof value !== 'string') return null;",
        "  if (!value.startsWith('/') || value.startsWith('//') || value.startsWith('/\\\\')) return null;",
        "  if (value.includes('\\\\') || value.includes(':')) return null;",
        "  const path = value.split('?')[0]?.split('#')[0];",
        '  if (path === LOGIN_PATH) return null;',
        '  return value;',
        '}',
      ].join('\n')
    );
    write(
      src,
      'features/auth/api.ts',
      [
        "import { useMutation, useQueryClient } from '@tanstack/react-query';",
        "import { client } from '@/api/client';",
        "import { toApiError } from '@/api/errors';",
        "import type { LoginFormValues } from './schemas';",
        '',
        'export function useLogin() {',
        '  const queryClient = useQueryClient();',
        '  return useMutation({',
        '    mutationFn: async (body: LoginFormValues) => {',
        "      const { data, error, response } = await client.POST('/api/auth/session', { body });",
        '      if (error) throw toApiError(response, error);',
        '      return data;',
        '    },',
        "    onSuccess: () => queryClient.invalidateQueries({ queryKey: ['auth'] }),",
        '  });',
        '}',
      ].join('\n')
    );
    write(
      src,
      'features/auth/components/LoginPage.tsx',
      [
        "import { Button } from '@/components/ui/button';",
        "import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';",
        "import { useLogin } from '../api';",
        "import { loginFormSchema } from '../schemas';",
        '',
        'export default function LoginPage() {',
        '  const login = useLogin();',
        '  void login;',
        '  void loginFormSchema;',
        '  return (',
        '    <Card>',
        '      <CardHeader>',
        '        <CardTitle>登录管理后台</CardTitle>',
        '        <CardDescription>使用你的账号继续</CardDescription>',
        '      </CardHeader>',
        '      <CardContent>',
        '        <Button type="submit">登录</Button>',
        '      </CardContent>',
        '    </Card>',
        '  );',
        '}',
      ].join('\n')
    );
    write(
      src,
      'features/auth/components/guards.tsx',
      [
        "import { Navigate, Outlet, useLocation } from 'react-router-dom';",
        "import { ApiError } from '@/api/errors';",
        "import { useCurrentUser } from '@/api/queries';",
        "import { ErrorState } from '@/components/shared/ErrorState';",
        "import { PageSkeleton } from '@/components/shared/PageSkeleton';",
        "import { homePathFor } from '../utils';",
        '',
        'export function RequireAuth() {',
        '  const { data: user, isSuccess, isPending, error, refetch } = useCurrentUser();',
        '  const location = useLocation();',
        '  if (isPending) return <PageSkeleton testId="auth-loading" />;',
        '  if (isSuccess && user) return <Outlet />;',
        '  if (!(error instanceof ApiError && error.status === 401)) {',
        '    return <ErrorState title="无法确认登录状态" message="请检查网络后重试" onRetry={() => void refetch()} />;',
        '  }',
        '  const returnTo = `${location.pathname}${location.search}`;',
        '  return <Navigate to={`/login?returnTo=${encodeURIComponent(returnTo)}`} replace />;',
        '}',
        '',
        'export function RequireAdmin() {',
        '  const { data: user, isSuccess } = useCurrentUser();',
        '  if (!isSuccess || !user || user.role !== \'admin\') return <Navigate to="/403" replace />;',
        '  return <Outlet />;',
        '}',
        '',
        'export function HomeRedirect() {',
        '  const { data: user, isSuccess } = useCurrentUser();',
        '  if (isSuccess && user) return <Navigate to={homePathFor(user, new URLSearchParams())} replace />;',
        '  return <Navigate to="/login" replace />;',
        '}',
      ].join('\n')
    );

    // layouts（06 第 10.1、10.2 节）
    write(
      src,
      'layouts/AppSidebar.tsx',
      [
        "import { NAV_ITEMS } from '@/app/nav';",
        '',
        'export function AppSidebar() {',
        '  return <nav>{NAV_ITEMS.length}</nav>;',
        '}',
      ].join('\n')
    );
    write(
      src,
      'layouts/AppShell.tsx',
      [
        "import { Outlet, useMatches, useNavigation } from 'react-router-dom';",
        "import { useCurrentUser } from '@/api/queries';",
        "import { PageSkeleton } from '@/components/shared/PageSkeleton';",
        "import { RouteProgress } from '@/components/shared/RouteProgress';",
        "import { AppSidebar } from './AppSidebar';",
        "import { AppTopbar } from './AppTopbar';",
        "import { CommandPalette } from './CommandPalette';",
        '',
        'export function AppShell() {',
        '  const { isSuccess } = useCurrentUser();',
        '  const navigation = useNavigation();',
        '  if (!isSuccess) return <PageSkeleton />;',
        '  return (',
        '    <div className="flex h-dvh overflow-hidden">',
        '      <AppSidebar />',
        '      <div className="flex min-w-0 flex-1 flex-col">',
        '        <AppTopbar title="" />',
        '        <main className="flex-1 overflow-y-auto p-4 md:p-6">',
        '          <Outlet />',
        '        </main>',
        '      </div>',
        '      <CommandPalette />',
        "      <RouteProgress navigating={navigation.state !== 'idle'} />",
        '    </div>',
        '  );',
        '}',
      ].join('\n')
    );

    // components/shared（06 第 11.2 节）
    write(
      src,
      'components/shared/TableSkeleton.tsx',
      [
        "import { Skeleton } from '@/components/ui/skeleton';",
        '',
        'export function TableSkeleton({ rows, testId }: { rows: number; testId?: string }) {',
        '  return (',
        '    <div className="space-y-3 rounded-lg border bg-card p-4" data-testid={testId} aria-busy="true" aria-label="加载中">',
        '      {Array.from({ length: rows }, (_, index) => (',
        '        <Skeleton key={index} className="h-8 w-full" />',
        '      ))}',
        '    </div>',
        '  );',
        '}',
      ].join('\n')
    );
    write(
      src,
      'components/shared/DataTable.tsx',
      [
        "import { flexRender, getCoreRowModel, useReactTable, type ColumnDef } from '@tanstack/react-table';",
        "import type { ReactNode } from 'react';",
        "import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';",
        "import { useDelayedPending } from '@/lib/use-delayed-pending';",
        "import { cn } from '@/lib/utils';",
        "import { EmptyState } from './EmptyState';",
        "import { ErrorState } from './ErrorState';",
        "import { TableSkeleton } from './TableSkeleton';",
        '',
        'export type DataTableProps<TData> = {',
        '  columns: ColumnDef<TData, unknown>[];',
        '  data: TData[];',
        '  emptyTitle: string;',
        '  emptyAction?: ReactNode;',
        '  mobileCard?: (row: TData) => ReactNode;',
        '};',
        '',
        'export function DataTable<TData>(props: DataTableProps<TData>) {',
        '  const { columns, data, emptyTitle, emptyAction, mobileCard } = props;',
        '  const showSkeleton = useDelayedPending(false);',
        '  const table = useReactTable({ data, columns, getCoreRowModel: getCoreRowModel() });',
        '  if (showSkeleton) return <TableSkeleton rows={5} />;',
        '  if (data.length === 0) return <EmptyState title={emptyTitle} action={emptyAction} />;',
        '  return <ErrorState title="加载失败" onRetry={() => undefined} />;',
        '}',
        '',
        'export const cellClassName = cn;',
        'void flexRender;',
        'void TableCell;',
        'void TableHead;',
        'void TableHeader;',
        'void TableRow;',
        'void TableBody;',
        'void Table;',
        'void mobileCard;',
      ].join('\n')
    );

    // lib 的合法出处（R-storage、R-location、R-查看器地址 各自唯一的例外文件）
    write(
      src,
      'lib/storage.ts',
      [
        "const PREFIX = 'pus-admin.';",
        '',
        'export function loadSetting(key: string): string | null {',
        '  return window.localStorage.getItem(`${PREFIX}${key}`);',
        '}',
        '',
        'export function saveSetting(key: string, value: string): void {',
        '  window.localStorage.setItem(`${PREFIX}${key}`, value);',
        '}',
      ].join('\n')
    );
    write(src, 'lib/reload.ts', 'export function reloadPage(): void {\n  window.location.reload();\n}\n');
    write(
      src,
      'lib/pick.ts',
      'export function first<T>(items: readonly T[]): T | undefined {\n  return items[0];\n}\n\nexport const second = <T>(items: readonly T[]): T | undefined => items[1];\n'
    );
    write(
      src,
      'lib/viewer.ts',
      [
        'export function viewerUrl(sessionId: string): string {',
        '  return `/chrome-viewer/index.html?sessionId=${encodeURIComponent(sessionId)}&autoConnect=1`;',
        '}',
        '',
        'export function openViewer(sessionId: string): void {',
        "  window.open(viewerUrl(sessionId), '_blank', 'noopener,noreferrer');",
        '}',
      ].join('\n')
    );

    // api 的合法出处（R-XHR、R-/api/字面量、R-client调用）
    write(
      src,
      'api/queries.ts',
      [
        "import { useQuery } from '@tanstack/react-query';",
        "import { client } from './client';",
        "import { toApiError } from './errors';",
        "import type { paths } from './schema';",
        '',
        'export function useCurrentUser() {',
        '  return useQuery({',
        "    queryKey: ['auth', 'me'],",
        '    queryFn: async ({ signal }) => {',
        "      const { data, error, response } = await client.GET('/api/auth/me', { signal });",
        '      if (error) throw toApiError(response, error);',
        '      return data;',
        '    },',
        '  });',
        '}',
        '',
        'export type MeUser = paths;',
      ].join('\n')
    );
    write(
      src,
      'api/upload.ts',
      [
        "import { ApiError } from './errors';",
        '',
        'export function uploadWithProgress(path: string, body: FormData): Promise<unknown> {',
        '  return new Promise((resolve, reject) => {',
        '    const request = new XMLHttpRequest();',
        "    request.open('POST', path);",
        '    request.onload = () => {',
        '      resolve(request.response);',
        '    };',
        '    request.onerror = () => reject(new ApiError(0, "网络连接失败，请检查网络后重试"));',
        '    request.send(body);',
        '  });',
        '}',
      ].join('\n')
    );
    write(
      src,
      'api/search.ts',
      [
        "import { client } from './client';",
        '',
        'export async function searchUsers(keyword: string, signal: AbortSignal): Promise<unknown> {',
        "  const { data } = await client.GET('/api/admin/users', { params: { query: { search: keyword } }, signal });",
        '  return data;',
        '}',
      ].join('\n')
    );

    // playground：原生 fetch 与 /api/ 字面量的合法出处
    write(
      src,
      'features/playground/api.ts',
      [
        'export async function sendRequest(url: string, init?: RequestInit): Promise<Response> {',
        '  return fetch(url, init);',
        '}',
        '',
        'export const PLAYGROUND_HINT = "/api/ 请求在运行时才确定端点";',
      ].join('\n')
    );

    // 跨域只能引对方的 index.ts
    write(src, 'features/users/index.ts', 'export const userRoutes = [];\n');
    write(
      src,
      'features/sessions/__tests__/utils.test.ts',
      [
        "import { describe, expect, it } from 'vitest';",
        "import { userRoutes } from '@/features/users';",
        '',
        "describe('userRoutes', () => {",
        "  it('跨域只引 index.ts', () => {",
        '    expect(Array.isArray(userRoutes)).toBe(true);',
        '  });',
        '});',
      ].join('\n')
    );

    // 测试文件里被放行的禁用写法（规则对 __tests__/ 与 src/test/ 放行）
    write(
      src,
      'features/auth/__tests__/utils.test.ts',
      [
        "import { describe, expect, it } from 'vitest';",
        "import { safeReturnTo } from '../utils';",
        '',
        "describe('safeReturnTo', () => {",
        "  it('拒绝外站与登录页', () => {",
        "    expect(safeReturnTo('javascript:alert(1)')).toBe(null);",
        "    expect(safeReturnTo('//evil.example')).toBe(null);",
        '  });',
        '});',
      ].join('\n')
    );
    write(
      src,
      'features/auth/__tests__/LoginPage.test.tsx',
      [
        "import { renderWithApp } from '@/test/render';",
        "import { client } from '@/api/client';",
        '',
        'void renderWithApp;',
        "void client.GET('/api/auth/me');",
      ].join('\n')
    );
    write(src, 'lib/__tests__/storage.test.ts', "localStorage.setItem('x', '1');\n");
    write(src, 'lib/__tests__/reload.test.ts', 'window.location.reload();\n');
    write(src, 'api/__tests__/upload.test.ts', 'const xhr = new XMLHttpRequest();\nvoid xhr;\n');
    write(
      src,
      'lib/__tests__/viewer.test.ts',
      ["const url = '/chrome-viewer/index.html?sessionId=s1&autoConnect=1';", 'void url;'].join('\n')
    );
    write(
      src,
      'app/__tests__/router.test.tsx',
      [
        "import { createBrowserRouter } from 'react-router-dom';",
        '',
        'const routes = [];',
        "const router = createBrowserRouter(routes, { basename: '/console/' });",
        'void router;',
      ].join('\n')
    );

    const result = run(src);
    expect(result.status, result.output).toBe(0);
    expect(result.output).toContain('边界检查通过');
  });
});
