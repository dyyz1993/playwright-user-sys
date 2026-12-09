---
name: run-ui-tests
description: Guide for testing the admin console (admin-ui React SPA). Use when writing or running admin console component tests (vitest) or end-to-end Playwright tests against /admin/. Covers fixtures, seeded test data, data-testid conventions, and common pitfalls.
allowed-tools: "Read,Write,Edit,Bash(pnpm*),Bash(npx*),Grep,Glob,Task(Explore)"
---

# 管理台（admin-ui）界面测试

## 背景（F-13 切换后）

- 管理台是 `admin-ui/` 下的 React 单页应用，构建产物由管理端托管在 `/admin/`（前缀由 `ADMIN_UI_BASE_PATH` 决定）；旧 `/console/*` 由服务端 308 永久重定向到 `/admin/*`。
- 旧 EJS 后台（`src/views/**` 页面模板、`src/public/js|css`、`tests/ui/`、`playwright.ui.config.ts`、`test:ui*` 脚本）已全部删除。
- 管理台界面测试分两层，都在 `admin-ui/` 包里跑：
  1. **组件测试**：vitest + jsdom，与源码同目录的 `__tests__/` 下。
  2. **端到端**：Playwright，`admin-ui/tests/e2e/`，打真后端。
- 仓库根 `tests/e2e/` 只剩浏览器查看器与纯 JSON API 的 spec，不再覆盖管理台页面。

## Quick Start

```bash
# 组件测试（vitest，无需后端）
pnpm --dir admin-ui install --frozen-lockfile
pnpm --dir admin-ui run test

# 端到端（真后端 + 真浏览器；每个用例在 desktop/tablet/mobile 三个 project 各跑一遍）
ADMIN_E2E_BASE_URL=http://localhost:3000 \
ADMIN_E2E_USERNAME=admin \
ADMIN_E2E_PASSWORD=<管理员密码> \
pnpm --dir admin-ui run test:e2e
```

端到端前置条件：

- 管理端已在 `ADMIN_E2E_BASE_URL`（默认 `http://localhost:3000`）提供服务（本地 `pnpm dev:server`，或 docker compose 的 E2E 环境）。
- 用 `seeded` fixture 造数时，管理端需以 `ENABLE_E2E_TEST_ROUTES=true` 启动，`/api/admin/test/*` 造数接口才会注册。
- `ADMIN_E2E_PASSWORD` 没有兜底值，必须通过环境变量传入（fixtures 里密码为空会直接报错）。

## 测试分层速查

| 层 | 位置 | 运行方式 | 被测对象 |
|----|------|----------|----------|
| 组件测试 | `admin-ui/src/**/__tests__/`、`admin-ui/scripts/__tests__/` | `pnpm --dir admin-ui run test` | 单个组件 / hook / 纯函数（jsdom，不依赖后端） |
| 管理台端到端 | `admin-ui/tests/e2e/*.spec.ts` | `pnpm --dir admin-ui run test:e2e` | 真后端 + 真浏览器的完整页面链路 |
| 根 E2E | `tests/e2e/*.spec.ts` | 根目录 `pnpm test:e2e` / `playwright.viewer.config.ts` | 浏览器查看器、JSON API 回归（与管理台页面无关） |

## Playwright 配置要点（admin-ui/playwright.config.ts）

- `baseURL`：环境变量 `ADMIN_E2E_BASE_URL`，默认 `http://localhost:3000`。
- `testIdAttribute: 'data-testid'`：`getByTestId(...)` 直接对准前端约定的 `data-testid`。
- 三个 project：`desktop`（1440×900）、`tablet`（768×1024）、`mobile`（Pixel 7，390×844）——同一个用例会在三个视口各跑一遍，写用例时兼顾响应式。
- `workers: 1`、`fullyParallel: false`、`retries: 0`：所有用例共享一个真后端，串行是刻意的，不要改成并行。
- `trace` / `screenshot` / `video` 失败时保留；报告用 `pnpm --dir admin-ui exec playwright show-report` 查看。

```bash
# 只跑一个 spec / 一个视口
pnpm --dir admin-ui exec playwright test tests/e2e/users.spec.ts
pnpm --dir admin-ui exec playwright test --project=mobile
```

## fixtures（admin-ui/tests/e2e/fixtures.ts）——写端到端必须从这里导入

写新 spec 时 `import { TEST, expect, consoleUrl, ... } from './fixtures'`，**不要**直接 `import { test } from '@playwright/test'`。

| fixture / helper | 用途 |
|------------------|------|
| `consoleBaseURL` | `<baseURL>/admin`。全目录只有 fixtures.ts 一处出现路由前缀；拼页面地址一律用 `consoleUrl(consoleBaseURL, '/users')`，spec 里不直接写 `/admin` |
| `adminPage` | 已通过真实登录接口拿到管理员 Cookie 的页面上下文 |
| `userPage` | 用造数普通用户登录的页面上下文，验证 403 与普通用户视角 |
| `seeded` | 默认数据集（前缀 `e2e_`：6 个普通用户 + 机器 + 六种状态会话），用例结束自动清理；取值见 `seed.ts` 的 `DefaultDatasetResult`（如 `seeded.users.activePrimary`） |
| `guard` | 巡检护栏（`monitor-guard.ts`）：依赖在线机器 / 活跃会话的断言段包进 `guard.freshLive(async (live) => { ... })`，避免被后端定时巡检改写 |
| `consoleUrl` / `consolePathname` | 拼页面地址 / 取不带 origin 的路径（校验 URL 用） |
| `waitForApi(page, path, predicate)` | 等页面发出并收到某接口的响应；配 `hasMethod('POST')`、`hasQueryParam('q', 'xxx')` 筛选 |
| `visibleRow(page, rowId)` | 列表行定位：DataTable 同时渲染桌面 table 与移动 ul，取当前可见的那个 |
| `waitForRouteSettled(page)` | 等路由进度条收起、字体与渲染稳定 |
| `applyTheme(page, 'light' \| 'dark')` | 切浅色/深色主题（axe 扫描前必用） |
| `expectNoAxeViolations(page, label)` | axe 可访问性扫描，critical/serious 违规为零才算过 |
| `expectForbiddenForUser(...)` | 普通用户访问管理页：断言 403 页且期间没发管理接口 |
| `openUserAccountMenu` / `grantClipboard` / `expectClipboardText` / `dropFilesOn` | 账号菜单（含移动端抽屉）、剪贴板验证、拖拽上传 |

## 写用例的约定（以现有 spec 为准）

- 元素定位优先 `page.getByTestId('users-table')` 这类语义 testid；Radix 下拉选项用 `page.getByRole('option', { name: '管理员' })`。
- 筛选、搜索状态同步在 URL query 上，断言用 `expect(page).toHaveURL(/role=admin/)`。
- 接口行为用 `waitForApi` 等真实响应，不要 `waitForTimeout` 硬等。
- 新 spec 放 `admin-ui/tests/e2e/<feature>.spec.ts`，命名风格参考现有 12 份 spec（auth、dashboard、users、sessions、machines、credits、logs、files、storage、profile、playground、visual）。

## 组件测试约定

- 测试文件与源码同目录放在 `__tests__/` 下（如 `src/components/shared/__tests__/DataTable.test.tsx`）。
- 渲染用 `renderWithApp`（`src/test/render.tsx`）：已包好 Router 与全新的 QueryClient，用 `useSearchParams` / `useNavigate` / `useQuery` 的组件可直接渲染。
- `admin-ui/vitest.config.ts`：environment jsdom；`src/lib`、`src/components/shared`、`src/features` 各有覆盖率阈值。
- 完整本地检查：`pnpm --dir admin-ui run check`（typecheck + lint + format + test + build）。

## 硬性约束

1. **数据隔离**：不依赖库里已有数据。静态数据用 `seeded`；在线机器 / 活跃会话用 `guard`；自造数据用唯一前缀并在 finally 里清理（参考 `seed.ts` / `monitor-guard.ts`）。
2. **具体数值断言**：`expect(rows.count()).toBeGreaterThanOrEqual(6)`，不要 `toBeGreaterThan(0)` / `toBeTruthy()`；造了几条就断言能对上的具体数。
3. **不写死凭据**：管理员密码走 `ADMIN_E2E_PASSWORD` 环境变量；spec 与模板里不得出现真实密码字面量。

## Common Issues

| 问题 | 处理 | 详见 |
|------|------|------|
| strict mode violation | 优先唯一 `data-testid`；列表行用 `visibleRow`（内部带 `visible=true` + `.first()`） | [troubleshooting.md](references/troubleshooting.md#strict-mode-violation) |
| axe 误报 aria-hidden-focus / color-contrast | 等弹层动画完全关闭、有限 CSS 过渡放完再扫 | [troubleshooting.md](references/troubleshooting.md#axe-误报弹层未关完或颜色过渡半路) |
| 造的数据被后端巡检改写成假失败 | 断言段放进 `guard.freshLive` 的安全窗口 | [troubleshooting.md](references/troubleshooting.md#造的在线机器活跃会话被巡检改写) |
| 等元素超时 | 用 `waitForApi` 等接口、`waitForRouteSettled` 等渲染，别硬等 | [troubleshooting.md](references/troubleshooting.md#timeout-等元素超时) |

## Quick Reference

- [测试模式](references/test-patterns.md) - 导航、定位、等待、断言的常用写法（新后台实例）
- [数据管理](references/test-data-management.md) - seeded / guard / 自造数据的生命周期
- [排障手册](references/troubleshooting.md) - 常见失败与修复
- [代码模板](examples/) - 可直接复制的新写法模板
