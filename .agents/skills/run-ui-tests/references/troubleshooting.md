# 管理台测试排障手册

以 `admin-ui/tests/e2e/` 的真实踩坑为准。旧 EJS 后台时代的条目（ffmpeg 缺视频依赖、
`playwright.ui.config.ts` 的 executablePath 等）已随 F-13 切换删除；环境里缺浏览器依赖
一律先 `pnpm --dir admin-ui exec playwright install --with-deps chromium`。

## Strict mode violation

**现象：**

```
Error: strict mode violation: locator('text=仪表盘') resolved to 3 elements
```

**原因：** Playwright 默认要求 locator 恰好命中一个元素。管理台同一文案常在侧栏、移动抽屉、
页面标题各出现一次；DataTable 更是同时渲染桌面 table 与移动 ul 两套行。

**修复：**

```typescript
// ✅ 首选唯一 testid（配置已设 testIdAttribute: 'data-testid'）
await expect(adminPage.getByTestId('users-table')).toBeVisible();

// ✅ 列表行用 fixtures 的 visibleRow：data-row-id + visible=true + .first()
const row = visibleRow(adminPage, String(seeded.users.activePrimary.id));
await expect(row).toBeVisible();

// ✅ 缩小范围而不是无脑 .first()：先想清楚多出来的元素是谁
await expect(adminPage.locator('nav[aria-label="主导航"]')).toContainText('用户管理');
```

---

## axe 误报：弹层未关完或颜色过渡半路

**现象 A（aria-hidden-focus）：** 切完主题紧接着跑 axe，报 serious 级 `aria-hidden-focus`。
**原因：** Radix 菜单有关闭退出动画，菜单还在时 Radix 给应用根节点加 `aria-hidden`，
可聚焦元素被判定违规。测试机负载高时动画变慢，这个竞态真实撞到过。

```typescript
// ✅ 等主题选项元素完全 detached（含退出动画）再继续；fixtures 的 applyTheme 已内置这段
await page.getByTestId('theme-option-dark').click();
await page.getByTestId('theme-option-dark').waitFor({ state: 'detached' });
```

**现象 B（color-contrast）：** 同一份代码本地全绿、CI 上 mobile project 的深色仪表盘偶发
serious 级 color-contrast 违规。
**原因：** 按钮/卡片带 `transition-all`（默认 150ms），切主题后立刻扫描，axe 读到的是过渡
半路的插值色。

**修复：** `expectNoAxeViolations` 已内置「等有限的 CSS 过渡/动画放完再扫」（无限循环的
加载动画、骨架屏会被跳过，兜底 2 秒）。自己扫 axe 前也要做同样的等待；注意必须跳过
`iterations === Infinity` 的动画，否则永远等不完。

---

## 造的在线机器/活跃会话被巡检改写

**现象：** 断言「活跃会话数为 N」偶发失败；同一份代码在测试机上重跑又通过。
**原因：** 后端点数巡检每 5 秒一轮，没有真实 gRPC 连接的机器上的 created/connected 会话
被结算成 error（实测造数后 3.6～5.0 秒内必被结算）；机器巡检每 30 秒一轮，库里在线但无
连接的机器被标离线。

**修复：** 依赖在线机器 / 活跃会话的断言段放进 `guard.freshLive`（探针刻度对齐 + 90 秒
重连窗口），不要直接用 `seeded` 里的机器/会话状态做强断言：

```typescript
await guard.freshLive(async (live) => {
  await expect(adminPage.getByTestId('stat-active-sessions')).toContainText(...);
});
```

详见 [test-data-management.md](test-data-management.md) 第 3 节与 `admin-ui/tests/e2e/monitor-guard.ts` 的注释。

---

## Timeout 等元素超时

**现象：**

```
Error: Timed out 7000ms waiting for expect(locator).toBeVisible()
```

**排查顺序：**

```typescript
// 1. 元素到底存不存在（可能选择器错了，或页面根本没渲染出来）
const count = await adminPage.getByTestId('users-table').count();
console.log('count =', count, 'url =', adminPage.url());

// 2. 是不是在等接口数据：改成等真实响应，而不是干等元素
const listApi = waitForApi(adminPage, '/api/admin/users');
await adminPage.goto(consoleUrl(consoleBaseURL, '/users'));
await listApi;
await expect(adminPage.getByTestId('users-table')).toBeVisible();

// 3. 是不是路由切换动画没走完（进度条还盖在上面）
await waitForRouteSettled(adminPage);
```

配置里 `actionTimeout` 15 秒、`expect` 7 秒——单独调大某个超时前，先确认不是选择器或
等待策略的问题。

---

## Flaky：偶发通过偶发失败

| 原因 | 修复 |
|------|------|
| 弹层/菜单退出动画没走完就点下一个元素 | 等 `state: 'detached'`（见上面 axe 条目） |
| 接口数据还没回来就断言 | `waitForApi` 等真实响应；「最终状态」用 `expect.poll` |
| 管理台全局轮询让 `networkidle` 等不到 | 别用 networkidle，用 `waitForApi` 定向等 |
| 造的数据被巡检改写 | `guard.freshLive` 安全窗口（见上文） |
| 用例间数据残留 | 全部走 `seeded` / `guard`（自带前后清理）；自造数据 finally 里 `clearSeeded` |
| 三个视口只有窄视口失败 | 桌面 table 与移动 ul 双渲染，行定位用 `visibleRow` |

用 `test.step()` 分段能让失败信息更可读：

```typescript
await test.step('打开用户列表并等接口返回', async () => { ... });
```

---

## 端口 3000 被占用（EADDRINUSE）

```bash
# 查谁占着 3000（按端口定位，不要按进程名杀）
lsof -iTCP:3000 -sTCP:LISTEN
```

- 是自己之前起的管理端 → 复用它（e2e 不自己起服务，直接对着 `ADMIN_E2E_BASE_URL` 跑）；
- 是别的进程 → 换端口起管理端，`ADMIN_E2E_BASE_URL` 指向新端口。

注意：e2e 配置没有 webServer，**Playwright 不会替你起管理端**——先确认服务活着：
`curl -sf http://localhost:3000/health`。

---

## 登录失败：缺少管理员密码

```
Error: 缺少管理员密码：请通过环境变量 ADMIN_E2E_PASSWORD 传入
```

fixtures 故意不设兜底密码。运行时带上三个环境变量：

```bash
ADMIN_E2E_BASE_URL=http://localhost:3000 \
ADMIN_E2E_USERNAME=admin \
ADMIN_E2E_PASSWORD=<管理员密码> \
pnpm --dir admin-ui run test:e2e
```

`ADMIN_E2E_USERNAME` 默认 `admin`，账号不存在或密码错时登录接口会返回 401 并在 fixtures
里直接抛错（带 HTTP 状态与响应体）。

---

## 造数接口 404 / 403

`/api/admin/test/*` 只在管理端以 `ENABLE_E2E_TEST_ROUTES=true` 启动时注册。本地跑
`pnpm dev:server` 时把这个环境变量带上，或直接用 docker compose 的 E2E 环境
（见 `.github/workflows/e2e-smoke-test.yml` 的做法）。

---

## Debug Checklist

- [ ] `curl http://localhost:3000/health` 管理端活着？机器端注册了吗？
- [ ] 用浏览器手动打开 `ADMIN_E2E_BASE_URL/admin`，页面正常？
- [ ] 失败用例的 trace / 截图 / 视频（`test-results/`、`playwright-report/`）
      `pnpm --dir admin-ui exec playwright show-report`
- [ ] 单跑这一个 spec 一个 project 复现：`pnpm --dir admin-ui exec playwright test tests/e2e/xxx.spec.ts --project=desktop`
- [ ] 浏览器控制台报错（trace 里有 console 记录）
- [ ] 三个 project 是同一用例都挂还是只有 mobile？只有 mobile → 八成是桌面/移动双渲染定位问题
- [ ] 测试机负载高吗？负载上百时动画/接口变慢，超时类失败先看机器负载再定性

## Useful Commands

```bash
# 列出所有用例（不执行）
pnpm --dir admin-ui exec playwright test --list

# 跑单个 spec / 单个视口
pnpm --dir admin-ui exec playwright test tests/e2e/users.spec.ts
pnpm --dir admin-ui exec playwright test --project=mobile

# 带 Playwright API 调试日志
DEBUG=pw:api pnpm --dir admin-ui exec playwright test tests/e2e/auth.spec.ts

# 组件测试（vitest，不需要后端）
pnpm --dir admin-ui run test
```
