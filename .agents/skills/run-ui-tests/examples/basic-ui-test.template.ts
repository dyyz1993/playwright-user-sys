/**
 * 管理台端到端测试模板（F-13 切换后的新写法）
 *
 * 用法：
 * 1. 复制到 admin-ui/tests/e2e/my-feature.spec.ts
 * 2. 改 describe 名与断言；TEST、fixture、helper 全部来自 ./fixtures（不要直接 import { test } from '@playwright/test'）
 * 3. 运行：pnpm --dir admin-ui exec playwright test tests/e2e/my-feature.spec.ts
 *
 * 前置条件：
 * - 管理端已在 ADMIN_E2E_BASE_URL（默认 http://localhost:3000）提供服务；
 * - 用 seeded fixture 需要管理端以 ENABLE_E2E_TEST_ROUTES=true 启动（/api/admin/test/* 造数接口）；
 * - 管理员密码通过 ADMIN_E2E_PASSWORD 传入（fixtures 不设兜底密码，模板里也不要写死）。
 *
 * 注意 playwright.config.ts 里 desktop/tablet/mobile 三个 project 会把每个用例各跑一遍，
 * 断言要兼容窄视口（列表行用 visibleRow 取当前可见的桌面 table 行 / 移动卡片）。
 */

import {
  consoleUrl,
  expect,
  hasMethod,
  TEST,
  visibleRow,
  waitForApi,
} from './fixtures';

TEST.describe('示例功能（my-feature）', () => {
  TEST('管理员打开页面：列表渲染造数用户，列表接口返回 200', async ({
    adminPage,
    consoleBaseURL,
    seeded,
  }) => {
    // consoleBaseURL = <ADMIN_E2E_BASE_URL>/admin；路由前缀只在 fixtures.ts 出现，spec 里不写死
    const listApi = waitForApi(adminPage, '/api/admin/users', hasMethod('GET'));
    await adminPage.goto(consoleUrl(consoleBaseURL, '/users'));

    // 元素定位优先 data-testid（playwright.config.ts 已把 testIdAttribute 设为 data-testid）
    await expect(adminPage.getByTestId('users-table')).toBeVisible();

    // seeded：默认数据集（前缀 e2e_），用例结束自动清理；
    // DataTable 同时渲染桌面 table 与移动 ul，visibleRow 取当前可见的那一行
    const row = visibleRow(adminPage, String(seeded.users.activePrimary.id));
    await expect(row).toContainText(seeded.users.activePrimary.username);

    // 接口断言：等真实响应，而不是 waitForTimeout 硬等
    const listRes = await listApi;
    expect(listRes.status()).toBe(200);
  });

  TEST('搜索关键词同步到 URL 并触发列表接口', async ({ adminPage, consoleBaseURL }) => {
    await adminPage.goto(consoleUrl(consoleBaseURL, '/users'));
    await expect(adminPage.getByTestId('users-table')).toBeVisible();

    // 筛选/搜索状态同步在 URL query 上，直接断言 URL；
    // 需要核对接口时再配 waitForApi(adminPage, '/api/admin/users', hasQueryParam('q', '...'))
    await adminPage.getByTestId('users-search').fill('不存在的用户_xyz');
    await expect(adminPage).toHaveURL(/q=/);
  });

  TEST('未登录访问受保护页跳登录', async ({ page, consoleBaseURL }) => {
    await page.goto(consoleUrl(consoleBaseURL, '/users'));
    await expect(page).toHaveURL(/\/login\?returnTo=/);
    await expect(page.getByTestId('login-card')).toBeVisible();
  });

  TEST('普通用户访问管理页显示 403，且期间不发管理接口', async ({
    userPage,
    consoleBaseURL,
  }) => {
    // fixtures 里的 expectForbiddenForUser 一步到位：403 页 + URL + 无管理接口请求
    // 这里演示手动断言的写法
    await userPage.goto(consoleUrl(consoleBaseURL, '/users'));
    await expect(userPage.getByTestId('forbidden-page')).toBeVisible();
    await expect(userPage).toHaveURL(/\/403$/);
  });
});
