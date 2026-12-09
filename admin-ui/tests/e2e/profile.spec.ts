import type { Page, Request } from '@playwright/test';
import {
  applyTheme,
  consoleUrl,
  expect,
  expectNoAxeViolations,
  grantClipboard,
  hasMethod,
  expectClipboardText,
  TEST,
  USERNAME,
  waitForApi,
  waitForRouteSettled,
} from './fixtures';
import { loginAsAdmin } from './seed';

const API_KEY = '/api/users/me/api-key';
const REGENERATE = '/api/users/me/apikey/regenerate';
const VERIFY = '/api/auth/verify';
const ME = '/api/users/me';
const ME_PASSWORD = '/api/users/me/password';
/** 与 @/lib/format 同口径：页面就是用这两个函数渲染积分与统计的 */
const formatNumber = (value: number): string => new Intl.NumberFormat('zh-CN').format(value);
function formatDuration(seconds: number): string {
  if (seconds < 60) return `${Math.floor(seconds)} 秒`;
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  return hours > 0 ? (minutes > 0 ? `${hours} 小时 ${minutes} 分` : `${hours} 小时`) : `${minutes} 分钟`;
}

/** 统计页面发出的「路径以 path 结尾、方法匹配」的请求数 */
function requestCounter(page: Page, path: string, method: string = 'GET'): () => number {
  let total = 0;
  const record = (request: Request) => {
    if (new URL(request.url()).pathname.endsWith(path) && request.method() === method) {
      total += 1;
    }
  };
  page.on('request', record);
  return () => total;
}

TEST.describe('个人资料（profile）', () => {
  TEST(
    '管理员可访问：全站积分明细入口、API Key 按需取回/显示/复制与测试连接',
    async ({ adminPage, consoleBaseURL }) => {
      const keyFetches = requestCounter(adminPage, API_KEY);
      const apiCalls: string[] = [];
      adminPage.on('request', (request) => {
        const url = new URL(request.url());
        if (url.pathname.startsWith('/api/')) {
          apiCalls.push(`${request.method()} ${url.pathname}${url.search}`);
        }
      });

      await adminPage.goto(consoleUrl(consoleBaseURL, '/profile'));
      await expect(adminPage.getByTestId('profile-username')).toHaveText(USERNAME);
      await expect(adminPage.getByTestId('profile-role')).toContainText('管理员');
      await expect(adminPage.getByTestId('profile-credits-all')).toHaveText('查看全部积分明细');
      await adminPage.waitForLoadState('networkidle');

      // 首屏自己发出统计、最近积分、运行配置各 1 次；进页面不取 Key，默认显示 16 个圆点
      expect(apiCalls.filter((call) => call === 'GET /api/users/me/stats')).toHaveLength(1);
      expect(apiCalls.filter((call) => call === 'GET /api/users/me/credits?limit=5')).toHaveLength(1);
      expect(apiCalls.filter((call) => call === 'GET /api/config')).toHaveLength(1);
      expect(keyFetches()).toBe(0);

      const keyText = adminPage.getByTestId('profile-key');
      await expect(keyText).toHaveText('••••••••••••••••');
      await expect(adminPage.getByTestId('profile-key-copy')).toHaveCount(0);

      // 点「显示」：按需取回一次；还没有 Key 就先生成一个
      const revealReq = waitForApi(adminPage, API_KEY);
      await adminPage.getByTestId('profile-key-toggle').click();
      expect((await revealReq).status()).toBe(200);
      expect(keyFetches()).toBe(1);

      if (await adminPage.getByText('尚未生成 API Key').isVisible()) {
        const generateReq = waitForApi(adminPage, REGENERATE, hasMethod('POST'));
        await adminPage.getByTestId('profile-key-reset').click();
        expect((await generateReq).ok()).toBe(true);
        await expect(adminPage.getByTestId('profile-key-result')).toBeVisible();
        await adminPage.keyboard.press('Escape');
        await expect(adminPage.getByTestId('profile-key-result')).toHaveCount(0);
        // 生成后默认掩码显示，再点「显示」展开（Key 已取回，不再发请求）
        await adminPage.getByTestId('profile-key-toggle').click();
      }

      const fullKey = (await keyText.innerText()).trim();
      expect(fullKey).toMatch(/^[0-9a-f-]{32,36}$/);
      await expect(adminPage.getByTestId('profile-key-copy')).toBeVisible();

      // 隐藏 → 掩码「前 4 位 + … + 后 4 位」；再显示 → 完整 Key，取 Key 的请求总数一直是 1
      await adminPage.getByTestId('profile-key-toggle').click();
      await expect(keyText).toHaveText(`${fullKey.slice(0, 4)}…${fullKey.slice(-4)}`);
      await adminPage.getByTestId('profile-key-toggle').click();
      await expect(keyText).toHaveText(fullKey);
      expect(keyFetches()).toBe(1);

      // 重置确认框（危险操作）：焦点在「取消」；取消后关闭、没有发重置请求、焦点回到「重置 API Key」
      const regenerateCalls = requestCounter(adminPage, REGENERATE, 'POST');
      await adminPage.getByTestId('profile-key-reset').click();
      await expect(adminPage.getByTestId('profile-key-confirm')).toBeVisible();
      await expect(adminPage.getByTestId('profile-key-confirm-cancel')).toBeFocused();
      await adminPage.getByTestId('profile-key-confirm-cancel').click();
      await expect(adminPage.getByTestId('profile-key-confirm')).toHaveCount(0);
      expect(regenerateCalls()).toBe(0);
      await expect(adminPage.getByTestId('profile-key-reset')).toBeFocused();

      // 复制：剪贴板里是完整 Key
      await grantClipboard(adminPage);
      await adminPage.getByTestId('profile-key-copy').click();
      await expectClipboardText(adminPage, fullKey);

      // 测试连接：真实 GET /api/auth/verify，带 x-api-key、不带 Cookie；成功 Toast
      const verifyRequest = adminPage.waitForRequest(
        (request) => new URL(request.url()).pathname.endsWith(VERIFY) && request.method() === 'GET'
      );
      const verifyResponse = waitForApi(adminPage, VERIFY);
      await adminPage.getByTestId('profile-test-connection').click();
      const headers = await (await verifyRequest).allHeaders();
      expect(headers['x-api-key']).toBe(fullKey);
      expect(headers['cookie']).toBeUndefined();
      expect((await verifyResponse).status()).toBe(200);
      await expect(adminPage.getByText('连接成功，API Key 有效')).toBeVisible();
      expect(keyFetches()).toBe(1);

      // 「查看全部积分明细」跳到积分明细页
      await adminPage.getByTestId('profile-credits-all').click();
      await expect(adminPage).toHaveURL(/\/credits$/);
    }
  );

  TEST(
    '普通用户可访问：没有全站积分入口，个人积分与统计、资料更新与清空、修改密码校验',
    async ({ browser, baseURL, seeded, consoleBaseURL }) => {
      // 用 activeSecondary：它的会话被后端巡检结算时不会多扣点，余额 / 统计 / 流水条数都是确定的
      const user = seeded.users.activeSecondary;
      const origin = baseURL ?? 'http://localhost:3000';
      const context = await browser.newContext({ baseURL: origin });
      try {
        await loginAsAdmin(context.request, { username: user.username, password: user.password });
        const page = await context.newPage();
        await page.goto(consoleUrl(consoleBaseURL, '/profile'));

        await expect(page.getByTestId('profile-username')).toHaveText(user.username);
        await expect(page.getByTestId('profile-role')).toContainText('普通用户');
        await expect(page.getByTestId('profile-credits-all')).toHaveCount(0);
        await expect(page.getByTestId('forbidden-page')).toHaveCount(0);

        // 个人积分与统计：和接口一致（千分位、时长格式）；最近积分流水 3 条（充值 / 消耗 / 退还）
        const me = (
          (await (await context.request.get('/api/auth/me')).json()) as {
            data: { user: { credits: number } };
          }
        ).data.user;
        const stats = (
          (await (await context.request.get('/api/users/me/stats')).json()) as {
            data: { total_sessions: number; total_credits_used: number; total_duration: number };
          }
        ).data;
        await expect(page.getByTestId('profile-balance')).toHaveText(formatNumber(me.credits));
        await expect(page.getByTestId('profile-credits-used')).toHaveText(formatNumber(stats.total_credits_used));
        await expect(page.getByTestId('profile-sessions')).toHaveText(formatNumber(stats.total_sessions));
        await expect(page.getByTestId('profile-duration')).toHaveText(formatDuration(stats.total_duration));
        const historyRows = page.getByTestId('profile-credits-history').locator('tbody tr');
        await expect(historyRows).toHaveCount(3);
        await expect(page.getByTestId('profile-credits-history')).toContainText('+300');
        await expect(page.getByTestId('profile-credits-history')).toContainText('-70');
        await expect(page.getByTestId('profile-credits-history')).toContainText('+10');

        // 1. 更新邮箱与 Webhook：请求体两个字段都发；未改动时保存按钮禁用
        const saveButton = page.getByTestId('profile-save');
        const newEmail = `${user.username}_${Date.now().toString(36)}@example.com`;
        const webhook = 'https://example.com/e2e-hook';
        await expect(saveButton).toBeDisabled();
        await page.getByTestId('profile-email').fill(newEmail);
        await expect(saveButton).toBeEnabled();
        await page.getByTestId('profile-webhook').fill(webhook);

        const saveReq = waitForApi(page, ME, hasMethod('PUT'));
        await saveButton.click();
        const saveResponse = await saveReq;
        expect(saveResponse.ok()).toBe(true);
        expect(saveResponse.request().postDataJSON()).toEqual({ email: newEmail, webhook_url: webhook });
        await expect(page.getByText('资料已保存')).toBeVisible();
        await expect(saveButton).toBeDisabled();
        await expect(page.locator('main')).toContainText(newEmail);

        // 2. 清空两个框：请求体是两个空串（表示清空），只读区回到「未设置」
        await page.getByTestId('profile-email').fill('');
        await page.getByTestId('profile-webhook').fill('');
        const clearReq = waitForApi(page, ME, hasMethod('PUT'));
        await saveButton.click();
        const clearResponse = await clearReq;
        expect(clearResponse.ok()).toBe(true);
        expect(clearResponse.request().postDataJSON()).toEqual({ email: '', webhook_url: '' });
        await expect(page.locator('main')).toContainText('未设置');

        // 3. 表单校验：非法邮箱 / 非 http(s) 的 Webhook 不发请求
        const profilePuts = requestCounter(page, ME, 'PUT');
        await page.getByTestId('profile-email').fill('bad');
        await page.getByTestId('profile-webhook').fill('ftp://example.com/x');
        await saveButton.click();
        await expect(page.getByText('邮箱格式不正确')).toBeVisible();
        await expect(page.getByText('Webhook URL 必须是 http(s) 地址')).toBeVisible();
        expect(profilePuts()).toBe(0);

        // 4. 修改密码表单校验：两次新密码不一致 / 规则不满足，都不发请求
        const passwordPuts = requestCounter(page, ME_PASSWORD, 'PUT');
        await page.getByTestId('profile-current-password').fill(user.password);
        await page.getByTestId('profile-new-password').fill('NewValidPass123');
        await page.getByTestId('profile-confirm-password').fill('DifferentPass456');
        await page.getByTestId('profile-password-submit').click();
        await expect(page.getByText('两次输入的新密码不一致')).toBeVisible();

        await page.getByTestId('profile-new-password').fill('short');
        await page.getByTestId('profile-confirm-password').fill('short');
        await page.getByTestId('profile-password-submit').click();
        await expect(page.getByText('密码至少 8 个字符')).toBeVisible();
        expect(passwordPuts()).toBe(0);
      } finally {
        await context.close();
      }
    }
  );

  TEST('个人资料页浅色与深色模式 axe 可访问性零严重违规', async ({ adminPage, consoleBaseURL }) => {
    await adminPage.goto(consoleUrl(consoleBaseURL, '/profile'));
    await expect(adminPage.getByTestId('profile-key-reset')).toBeVisible();
    await waitForRouteSettled(adminPage);

    await applyTheme(adminPage, 'light');
    await expectNoAxeViolations(adminPage, 'profile-light');

    await applyTheme(adminPage, 'dark');
    await expectNoAxeViolations(adminPage, 'profile-dark');
  });
});
