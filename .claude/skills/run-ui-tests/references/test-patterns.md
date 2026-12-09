# 管理台端到端测试模式（admin-ui）

针对管理台（admin-ui React 单页应用，`/admin/`）的常用写法。所有例子以 `admin-ui/tests/e2e/` 现有 spec 的真实写法为准；`TEST`、`expect`、helper 一律从 `./fixtures` 导入。

## Table of Contents

1. [导航与等待](#1-导航与等待)
2. [元素定位](#2-元素定位)
3. [表单与弹层（Radix）](#3-表单与弹层radix)
4. [表格操作](#4-表格操作)
5. [等待策略](#5-等待策略)
6. [断言模式](#6-断言模式)
7. [主题与可访问性](#7-主题与可访问性)
8. [失败产物（trace/截图/视频）](#8-失败产物tracescreenshot视频)

---

## 1. 导航与等待

```typescript
// ✅ 好：地址用 consoleUrl 拼（路由前缀只在 fixtures.ts 出现），到达后断言关键元素可见
await adminPage.goto(consoleUrl(consoleBaseURL, '/users'));
await expect(adminPage.getByTestId('users-table')).toBeVisible();

// ✅ 好：需要渲染彻底稳定（跑 axe、截图）时等路由进度条收起
await adminPage.goto(consoleUrl(consoleBaseURL, '/dashboard'));
await waitForRouteSettled(adminPage);

// ❌ 坏：waitForTimeout 硬等（不确定、又拖慢）
await adminPage.goto(consoleUrl(consoleBaseURL, '/users'));
await adminPage.waitForTimeout(3000);
```

受保护页未登录会跳 `/login?returnTo=...`，登录后跳回原地址——直接断言 URL：

```typescript
await page.goto(consoleUrl(consoleBaseURL, '/users'));
await expect(page).toHaveURL(/\/login\?returnTo=/);
```

---

## 2. 元素定位

```typescript
// ✅ 首选：data-testid（配置已设 testIdAttribute）
await adminPage.getByTestId('login-username').fill(USERNAME);
await adminPage.getByTestId('users-search').fill('关键词');

// ✅ 语义角色：Radix 下拉的选项、按钮
await adminPage.getByTestId('users-role-filter').click();
await adminPage.getByRole('option', { name: '管理员' }).click();

// ✅ 可访问性名称定位（图标按钮没有 testid 时）
await adminPage.getByRole('button', { name: '清除筛选' }).click();

// ❌ 坏：脆弱的 CSS 选择器 / 文本坐标
await adminPage.locator('div.mt-4 > button:nth-child(2)').click();
```

「元素可见 ≠ 看得见」：窄视口下桌面表格隐藏、只渲染移动卡片列表。DataTable 同时渲染
桌面 table 与移动 ul，**用 `visibleRow` 取当前可见的那个**（内部带 `visible=true` 过滤 + `.first()`）：

```typescript
import { visibleRow } from './fixtures';

const row = visibleRow(adminPage, String(seeded.users.activePrimary.id));
await expect(row).toContainText(seeded.users.activePrimary.username);
```

不要自己写 `.first()` 去压 strict mode 报错——先想清楚是不是多套渲染（桌面/移动）并存，
是就用 `visibleRow` / `visible=true`；是文案在侧栏和页面标题各出现一次，就缩小定位范围。

---

## 3. 表单与弹层（Radix）

```typescript
// 打开弹层后断言它真的出现（Radix 弹层挂 portal，别按 DOM 层级找）
await adminPage.getByTestId('dashboard-quick-create').click();
await expect(adminPage.getByTestId('quick-create-user-dialog')).toBeVisible();

// 提交并等真实响应
const createRes = waitForApi(adminPage, '/api/admin/users', hasMethod('POST'));
await adminPage.getByTestId('quick-create-submit').click();
expect((await createRes).status()).toBe(201);

// 主题菜单这类带退出动画的弹层：等选项元素 detached 再做下一步，
// 否则 Radix 会给应用根节点加 aria-hidden，后续交互/axe 都会出问题
await page.getByTestId('theme-option-dark').click();
await page.getByTestId('theme-option-dark').waitFor({ state: 'detached' });
```

---

## 4. 表格操作

```typescript
// 按数据 id 找行（DataTable 给行写 data-row-id）
const row = visibleRow(adminPage, String(seeded.users.specialCharUser.id));
await expect(row).toBeVisible();

// 行内按钮：先锁行再在行内找 testid，避免命中别的行的同名按钮
await expect(row.getByTestId('user-row-delete')).toBeDisabled();

// 数量断言用具体数值：造了几条就断言能对上的数
const rows = adminPage.getByTestId('recent-session-row');
await expect(rows.first()).toBeVisible();
expect(await rows.count()).toBeGreaterThanOrEqual(6);

// XSS 转义：特殊字符按纯文本渲染，不产生真实元素
await expect(row).toContainText(seeded.users.specialCharUser.username);
expect(await row.locator('b').count()).toBe(0);
```

---

## 5. 等待策略

```typescript
// ✅ 等页面发出并收到某接口的响应（pathname 以 path 结尾匹配，不会误匹配别的路径）
const statsRefresh = waitForApi(adminPage, '/api/admin/dashboard/stats', hasMethod('GET'));
await adminPage.getByTestId('dashboard-refresh').click();
await statsRefresh;

// ✅ 等待条件成立（轮询），适合断言「最终状态」
await expect
  .poll(() => adminPage.evaluate(() => document.documentElement.classList.contains('dark')))
  .toBe(true);

// ✅ 按查询参数筛（fixtures 提供 hasQueryParam / hasMethod）
const searched = waitForApi(adminPage, '/api/admin/users', hasQueryParam('q', '关键词'));
await adminPage.getByTestId('users-search').fill('关键词');
await searched;

// ❌ 坏：networkidle 一刀切（管理台有轮询类请求时可能永远等不到）或固定 sleep
await page.waitForLoadState('networkidle');
```

---

## 6. 断言模式

```typescript
// URL 同步断言（筛选、搜索、分页都同步在 query 上）
await expect(adminPage).toHaveURL(/role=admin/);
await expect(adminPage).not.toHaveURL(/role=admin/);

// 文本断言
await expect(adminPage.getByTestId('login-error')).toContainText('用户名或密码错误');
await expect(adminPage.getByTestId('not-found-path')).toContainText('/no-such-page-e2e');

// 具体数值断言
expect(await rows.count()).toBeGreaterThanOrEqual(6);

// 页面无渲染异常（NaN/undefined 泄漏到界面上）
const bodyText = await adminPage.locator('main').innerText();
expect(bodyText).not.toMatch(/\b(NaN|undefined|Infinity)\b/);

// 普通用户视角的 403：fixtures 有现成组合断言
await expectForbiddenForUser(userPage, consoleBaseURL, '/users', '/api/admin/users');
```

---

## 7. 主题与可访问性

现有 spec 的固定做法：每个页面浅色、深色各扫一遍 axe。

```typescript
await adminPage.goto(consoleUrl(consoleBaseURL, '/dashboard'));
await waitForRouteSettled(adminPage);

await applyTheme(adminPage, 'light');
await expectNoAxeViolations(adminPage, 'dashboard-light');

await applyTheme(adminPage, 'dark');
await expectNoAxeViolations(adminPage, 'dashboard-dark');
```

`applyTheme` 内部会处理主题菜单动画与 `colorScheme` 同步；`expectNoAxeViolations`
会先等有限的 CSS 过渡放完再扫（否则 color-contrast 会读到过渡半路的插值色）。

---

## 8. 失败产物（trace/截图/视频）

配置（`admin-ui/playwright.config.ts`）已设 `trace: 'retain-on-failure'`、
`screenshot: 'only-on-failure'`、`video: 'retain-on-failure'`——**不要**在用例里手写
afterEach 截图逻辑，失败后直接看产物：

```bash
pnpm --dir admin-ui exec playwright show-report          # HTML 报告（含失败截图/视频）
pnpm --dir admin-ui exec playwright show-trace test-results/<case>/trace.zip
```

需要主动留证据（比如验收截图）时才显式截图：

```typescript
await adminPage.screenshot({ path: 'test-results/artifacts/dashboard.png', fullPage: true });
```
