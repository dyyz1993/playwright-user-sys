import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';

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

describe.each(BAD_SAMPLES)('坏样例：$name', ({ rel, content, rules }) => {
  it(`被拦下（${rules.join('、')}），退出码 1 且输出带规则名`, () => {
    const { src } = withTempSrc(rel, content);
    const result = run(src);
    expect(result.status).toBe(1);
    for (const rule of rules) {
      expect(result.output).toContain(`[${rule}]`);
    }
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
