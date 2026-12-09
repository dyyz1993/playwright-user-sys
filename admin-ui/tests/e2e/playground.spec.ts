import type { Page } from '@playwright/test';
import {
  applyTheme,
  consoleUrl,
  expect,
  expectForbiddenForUser,
  expectNoAxeViolations,
  grantClipboard,
  hasMethod,
  expectClipboardText,
  TEST,
  waitForApi,
  waitForRouteSettled,
} from './fixtures';

const API_KEY = '/api/users/me/api-key';
const REGENERATE = '/api/users/me/apikey/regenerate';
const VERIFY = '/api/auth/verify';
const AUTH_VERIFY_OPTION = /验证凭证/;
const SESSION_GET_OPTION = /会话详情/;

/** 切换端点：手机是下拉框，平板与桌面是端点列表；切换后地址栏带 ep=<id>（replace） */
async function selectEndpoint(page: Page, endpointId: string, optionName: RegExp): Promise<void> {
  const dropdown = page.getByTestId('playground-endpoint-select');
  if (await dropdown.isVisible()) {
    await dropdown.click();
    await page.getByRole('option', { name: optionName }).click();
  } else {
    await page.locator(`[data-endpoint-id="${endpointId}"]`).click();
  }
  await expect(page).toHaveURL(new RegExp(`ep=${endpointId}`));
}

TEST.describe('API Playground（playground）', () => {
  TEST(
    '环境信息卡、API Key 遮罩/显示/复制/重置、端点切换与真实发送验证凭证请求',
    async ({ adminPage, consoleBaseURL }) => {
      let regenerateCalls = 0;
      adminPage.on('request', (request) => {
        if (new URL(request.url()).pathname.endsWith(REGENERATE) && request.method() === 'POST') {
          regenerateCalls += 1;
        }
      });

      await adminPage.goto(consoleUrl(consoleBaseURL, '/playground'));
      const origin = new URL(adminPage.url()).origin;

      // 1. 环境信息卡：4 行；没配置对外地址时 API Base URL 就是当前站点的 origin，WS 地址把 http 换成 ws
      await expect(adminPage.getByTestId('playground-env-row')).toHaveCount(4);
      const envValue = (kind: string) =>
        adminPage.locator(`[data-testid="playground-env-row"][data-kind="${kind}"] code`).innerText();
      expect((await envValue('api-base-url')).trim()).toBe(origin);
      expect((await envValue('ws-url')).trim()).toBe(origin.replace(/^http/, 'ws') + '/ws/connect');
      expect((await envValue('grpc-port')).trim()).toMatch(/^\d+$/);
      expect((await envValue('proxy-port')).trim()).toMatch(/^\d+$/);

      // 2. 还没有 API Key 时先生成一个
      const keyValue = adminPage.getByTestId('playground-key-value');
      const generateButton = adminPage.getByTestId('playground-key-generate');
      if (await generateButton.isVisible()) {
        const generateReq = waitForApi(adminPage, REGENERATE, hasMethod('POST'));
        await generateButton.click();
        expect((await generateReq).ok()).toBe(true);
      }
      await expect(keyValue).toBeVisible();

      // 刚生成 / 重置出来的 Key 是展开的：先点「隐藏」回到掩码
      if (!(await keyValue.innerText()).includes('••••')) {
        await adminPage.getByTestId('playground-key-toggle').click();
      }
      const masked = (await keyValue.innerText()).trim();
      expect(masked).toMatch(/^.{4}••••.{4}$/);

      // 真掩码：没点「显示」时整页 HTML 里没有完整 Key，代码示例里只有占位符
      const keyResponse = await adminPage.request.get(API_KEY);
      const fullKey = ((await keyResponse.json()) as { data: { api_key: string } }).data.api_key;
      expect(fullKey.length).toBeGreaterThanOrEqual(16);
      expect(await adminPage.content()).not.toContain(fullKey);
      await expect(adminPage.getByTestId('playground-code')).toContainText('YOUR_API_KEY');

      // 显示 → 完整 Key；隐藏 → 掩码
      await adminPage.getByTestId('playground-key-toggle').click();
      await expect(keyValue).toHaveText(fullKey);
      await adminPage.getByTestId('playground-key-toggle').click();
      await expect(keyValue).toHaveText(masked);

      // 掩码状态下复制：剪贴板里是完整 Key
      await grantClipboard(adminPage);
      await adminPage.getByTestId('playground-key-copy').click();
      await expectClipboardText(adminPage, fullKey);

      // 3. 重置：危险操作确认框，焦点落「取消」；Esc 关闭不发请求，焦点回到「重置」
      const resetDialog = adminPage.getByTestId('playground-key-reset-dialog');
      const regenerateBeforeOpen = regenerateCalls;
      await adminPage.getByTestId('playground-key-reset').click();
      await expect(resetDialog).toBeVisible();
      await expect(adminPage.getByTestId('playground-key-reset-dialog-cancel')).toBeFocused();
      await adminPage.keyboard.press('Escape');
      await expect(resetDialog).toHaveCount(0);
      expect(regenerateCalls).toBe(regenerateBeforeOpen);
      await expect(adminPage.getByTestId('playground-key-reset')).toBeFocused();

      // 确认重置：真实请求，卡片显示新的 Key（展开），和响应一致、不同于旧 Key
      await adminPage.getByTestId('playground-key-reset').click();
      const resetReq = waitForApi(adminPage, REGENERATE, hasMethod('POST'));
      await adminPage.getByTestId('playground-key-reset-dialog-confirm').click();
      const resetResponse = await resetReq;
      expect(resetResponse.ok()).toBe(true);
      expect(regenerateCalls).toBe(regenerateBeforeOpen + 1);
      const newKey = ((await resetResponse.json()) as { data: { api_key: string } }).data.api_key;
      expect(newKey).not.toBe(fullKey);
      await expect(resetDialog).toHaveCount(0);
      await expect(keyValue).toHaveText(newKey);

      // 4. 端点切换：选「会话详情」→ 地址栏 ep=session-get、出现路径参数；不填 ID 时不能发送
      await selectEndpoint(adminPage, 'session-get', SESSION_GET_OPTION);
      await expect(adminPage.getByTestId('playground-endpoint-panel')).toContainText('/api/sessions/{id}');
      await expect(adminPage.getByTestId('playground-path-param')).toBeVisible();
      await expect(adminPage.getByTestId('playground-send')).toBeDisabled();

      // 切回「验证凭证」并真实发送：请求头带新 Key（x-api-key）、不带 Cookie，响应 200
      await selectEndpoint(adminPage, 'auth-verify', AUTH_VERIFY_OPTION);
      const verifyRequest = adminPage.waitForRequest(
        (request) => new URL(request.url()).pathname.endsWith(VERIFY) && request.method() === 'GET'
      );
      const verifyResponse = waitForApi(adminPage, VERIFY);
      await adminPage.getByTestId('playground-send').click();
      const headers = await (await verifyRequest).allHeaders();
      expect(headers['x-api-key']).toBe(newKey);
      expect(headers['cookie']).toBeUndefined();
      expect((await verifyResponse).status()).toBe(200);

      await expect(adminPage.getByTestId('playground-response-status')).toContainText('200');
      await expect(adminPage.getByTestId('playground-response-body')).toContainText('"success": true');
    }
  );

  TEST(
    '快速创建用户与快速创建会话对话框（含 ?user= 预选与地址栏清理）',
    async ({ adminPage, consoleBaseURL, seeded }) => {
      // 带 ?user= 打开：快速创建会话对话框自动打开、身份预选该用户，地址栏的 user 参数被删掉
      const user = seeded.users.activeSecondary;
      await adminPage.goto(consoleUrl(consoleBaseURL, `/playground?user=${user.id}`));
      const sessionDialog = adminPage.getByTestId('playground-quick-session-dialog');
      await expect(sessionDialog).toBeVisible();
      await expect(sessionDialog).toContainText(user.username);
      await expect(adminPage).not.toHaveURL(/user=/);
      // 普通对话框：焦点落主按钮
      await expect(adminPage.getByTestId('playground-quick-session-confirm')).toBeFocused();

      // 取消：关闭、地址栏不变、焦点回到「快速创建会话」
      const urlBefore = adminPage.url();
      await adminPage.getByTestId('playground-quick-session-cancel').click();
      await expect(sessionDialog).toHaveCount(0);
      expect(adminPage.url()).toBe(urlBefore);
      await expect(adminPage.getByTestId('playground-quick-session')).toBeFocused();

      // 不带参数时不会自动打开
      await adminPage.goto(consoleUrl(consoleBaseURL, '/playground'));
      await expect(adminPage.getByTestId('playground-endpoint-panel')).toBeVisible();
      await expect(sessionDialog).toHaveCount(0);

      // 快速创建用户：共享的 QuickCreateUserDialog，真实创建后进入结果态
      const newUsername = `${seeded.prefix}pg_${Date.now().toString(36)}`;
      await adminPage.getByTestId('playground-quick-user').click();
      await expect(adminPage.getByTestId('quick-create-user-dialog')).toBeVisible();
      await expect(adminPage.getByTestId('quick-create-username')).toBeFocused();
      await adminPage.getByTestId('quick-create-username').fill(newUsername);

      const createReq = waitForApi(adminPage, '/api/admin/users', hasMethod('POST'));
      await adminPage.getByTestId('quick-create-submit').click();
      const createResponse = await createReq;
      expect(createResponse.status()).toBe(201);
      const created = ((await createResponse.json()) as { data: { api_key: string } }).data;

      await expect(adminPage.getByTestId('quick-create-result')).toBeVisible();
      await expect(adminPage.getByTestId('quick-create-result-key')).toHaveText(created.api_key);

      // 关闭结果态：对话框关掉，焦点回到「快速创建用户」
      await adminPage.getByTestId('quick-create-result-close').click();
      await expect(adminPage.getByTestId('quick-create-user-dialog')).toHaveCount(0);
      await expect(adminPage.getByTestId('playground-quick-user')).toBeFocused();
    }
  );

  TEST('非管理员访问 Playground 返回 403，且没有发出任何端点请求', async ({ userPage, consoleBaseURL }) => {
    await expectForbiddenForUser(userPage, consoleBaseURL, '/playground', VERIFY);
  });

  TEST('Playground 页浅色与深色模式 axe 可访问性零严重违规', async ({ adminPage, consoleBaseURL }) => {
    await adminPage.goto(consoleUrl(consoleBaseURL, '/playground'));
    await expect(adminPage.getByTestId('playground-key-card')).toBeVisible();
    await expect(adminPage.getByTestId('playground-endpoint-panel')).toBeVisible();
    await waitForRouteSettled(adminPage);

    await applyTheme(adminPage, 'light');
    await expectNoAxeViolations(adminPage, 'playground-light');

    await applyTheme(adminPage, 'dark');
    await expectNoAxeViolations(adminPage, 'playground-dark');
  });
});
