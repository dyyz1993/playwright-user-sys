import type { Request } from '@playwright/test';
import {
  applyTheme,
  consolePathname,
  consoleUrl,
  expect,
  expectNoAxeViolations,
  openUserAccountMenu,
  PASSWORD,
  TEST,
  USERNAME,
  waitForRouteSettled,
} from './fixtures';

TEST.describe('登录、权限、错误页与登出（auth）', () => {
  TEST('未登录访问受保护页跳登录并保留 returnTo，管理员登录后跳回原地址', async ({ page, consoleBaseURL, seeded }) => {
    const query = `q=${encodeURIComponent(seeded.prefix)}`;
    await page.goto(consoleUrl(consoleBaseURL, `/users?${query}`));

    await expect(page).toHaveURL(/\/login\?returnTo=/);
    await expect(page.getByTestId('login-card')).toBeVisible();
    await expect(page.getByTestId('login-footer')).toContainText('Playwright 用户管理系统. 保留所有权利.');

    await page.getByTestId('login-username').fill(USERNAME);
    await page.getByTestId('login-password').fill(PASSWORD);
    await page.getByTestId('login-password').press('Enter');

    await expect(page).toHaveURL(new RegExp(`${consolePathname(consoleBaseURL, '/users')}\\?${query}`));
    await expect(page.getByTestId('users-table')).toBeVisible();
  });

  TEST('空提交客户端校验与错误密码提示，保留用户名并清空密码', async ({ page, consoleBaseURL }) => {
    await page.goto(consoleUrl(consoleBaseURL, '/login'));
    await expect(page.getByTestId('login-card')).toBeVisible();

    // 确认无「记住我」且无侧栏
    await expect(page.getByText('记住我')).toHaveCount(0);
    await expect(page.locator('nav[aria-label="主导航"]')).toHaveCount(0);

    await page.getByTestId('login-submit').click();
    await expect(page.getByTestId('login-field-error-username')).toContainText('请输入用户名');
    await expect(page.getByTestId('login-field-error-password')).toContainText('请输入密码');

    await page.getByTestId('login-username').fill(USERNAME);
    await page.getByTestId('login-password').fill('WrongPassword999!');
    await page.getByTestId('login-submit').click();

    await expect(page.getByTestId('login-error')).toContainText('用户名或密码错误');
    await expect(page.getByTestId('login-username')).toHaveValue(USERNAME);
    await expect(page.getByTestId('login-password')).toHaveValue('');
    await expect(page).toHaveURL(/\/login$/);
  });

  TEST(
    '普通用户登录跳个人资料、访问管理页显示 403，且已停用用户被拒绝登录',
    async ({ page, consoleBaseURL, seeded }) => {
      // 已停用用户被拒绝
      await page.goto(consoleUrl(consoleBaseURL, '/login'));
      await expect(page.getByTestId('login-card')).toBeVisible();
      await page.getByTestId('login-username').fill(seeded.users.inactiveUser.username);
      await page.getByTestId('login-password').fill(seeded.users.inactiveUser.password);
      await page.getByTestId('login-submit').click();
      await expect(page.getByTestId('login-error')).toContainText('账户已被禁用');

      // 普通用户带合法 /profile returnTo 登录直达
      await page.goto(consoleUrl(consoleBaseURL, '/login?returnTo=%2Fprofile%3Ftab%3Dkey'));
      await page.getByTestId('login-username').fill(seeded.users.activePrimary.username);
      await page.getByTestId('login-password').fill(seeded.users.activePrimary.password);
      await page.getByTestId('login-submit').click();
      await expect(page).toHaveURL(/\/profile\?tab=key$/);
      await expect(page.getByTestId('forbidden-page')).toHaveCount(0);

      // 普通用户访问管理页 -> 403
      await page.goto(consoleUrl(consoleBaseURL, '/users'));
      await expect(page.getByTestId('forbidden-page')).toBeVisible();
      await expect(page).toHaveURL(/\/403$/);
      await expect(page.getByRole('heading', { name: '没有权限' })).toBeVisible();

      await page.getByTestId('forbidden-go-profile').click();
      await expect(page).toHaveURL(/\/profile$/);
    }
  );

  TEST(
    '管理员访问不存在路径展示 404，登出后失效且不可再访问管理页',
    async ({ adminPage, consoleBaseURL }, testInfo) => {
      await adminPage.goto(consoleUrl(consoleBaseURL, '/no-such-page-e2e'));
      await expect(adminPage.getByTestId('not-found-page')).toBeVisible();
      await expect(adminPage.getByTestId('not-found-path')).toContainText('/no-such-page-e2e');
      await expect(adminPage).toHaveTitle(/页面不存在/);

      await adminPage.getByTestId('not-found-go-dashboard').click();
      await expect(adminPage).toHaveURL(/\/dashboard$/);

      await openUserAccountMenu(adminPage, testInfo.project.name);
      const logoutReq = adminPage.waitForResponse(
        (res) => res.url().includes('/api/auth/session') && res.request().method() === 'DELETE'
      );
      await adminPage.getByTestId('user-menu-logout').click();
      await logoutReq;

      await expect(adminPage).toHaveURL(/\/login$/);
      await expect(adminPage.getByTestId('login-card')).toBeVisible();

      await adminPage.goto(consoleUrl(consoleBaseURL, '/users'));
      await expect(adminPage).toHaveURL(/\/login\?returnTo=%2Fusers$/);
    }
  );

  TEST(
    '登出后在应用内后退回受保护页：全程不渲染受保护页内容，最后落在登录页并带上 returnTo',
    async ({ adminPage, consoleBaseURL }, testInfo) => {
      // 造三层受保护页历史：/dashboard → /users → /sessions，然后登出
      await adminPage.goto(consoleUrl(consoleBaseURL, '/dashboard'));
      await expect(adminPage.getByTestId('stat-active-sessions')).toBeVisible();
      await adminPage.goto(consoleUrl(consoleBaseURL, '/users'));
      await expect(adminPage.getByTestId('users-table')).toBeVisible();
      await adminPage.goto(consoleUrl(consoleBaseURL, '/sessions'));
      await expect(adminPage.getByTestId('session-filter-bar')).toBeVisible();

      await openUserAccountMenu(adminPage, testInfo.project.name);
      const logoutReq = adminPage.waitForResponse(
        (res) => res.url().includes('/api/auth/session') && res.request().method() === 'DELETE'
      );
      await adminPage.getByTestId('user-menu-logout').click();
      await logoutReq;
      await expect(adminPage).toHaveURL(/\/login$/);

      // 受保护页只要真的渲染，就一定会发自己的数据请求：把它们全记下来，后退过程中应一个都没有
      const protectedDataRequests: string[] = [];
      const record = (request: Request) => {
        const url = new URL(request.url());
        if (/^\/api\/admin\/(users|sessions|dashboard)/.test(url.pathname)) {
          protectedDataRequests.push(`${request.method()} ${url.pathname}${url.search}`);
        }
      };
      adminPage.on('request', record);

      // 逐层后退：登出用的是 replace，/sessions 的历史项已被登录页占住；
      // 再往后退每一层都被登录守卫接住，不渲染受保护页内容，最后落在带 returnTo 的登录页
      for (const returnTo of ['users', 'dashboard']) {
        await adminPage.goBack();
        await expect
          .poll(
            () => {
              const url = new URL(adminPage.url());
              return `${url.pathname.endsWith('/login') ? 'login' : url.pathname}|${url.searchParams.get('returnTo') ?? ''}`;
            },
            { timeout: 15_000 }
          )
          .toBe(`login|/${returnTo}`);
        await expect(adminPage.getByTestId('login-card')).toBeVisible();
      }
      await adminPage.waitForTimeout(600);
      expect(
        protectedDataRequests,
        `后退过程中不应发出受保护页的数据请求，实际：${protectedDataRequests.join(', ')}`
      ).toEqual([]);
      await expect(adminPage.getByTestId('users-table')).toHaveCount(0);
      await expect(adminPage.getByTestId('sessions-table')).toHaveCount(0);
      adminPage.off('request', record);
    }
  );

  TEST('登录页浅色与深色模式 axe 可访问性零严重违规', async ({ page, consoleBaseURL }) => {
    await page.goto(consoleUrl(consoleBaseURL, '/login'));
    await expect(page.getByTestId('login-card')).toBeVisible();
    await waitForRouteSettled(page);

    await applyTheme(page, 'light');
    await expectNoAxeViolations(page, 'login-light');

    await applyTheme(page, 'dark');
    await expectNoAxeViolations(page, 'login-dark');
  });
});
