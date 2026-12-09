import {
  applyTheme,
  consoleUrl,
  expect,
  expectNoAxeViolations,
  TEST,
  USERNAME,
  visibleRow,
  waitForRouteSettled,
} from './fixtures';

TEST.describe('用户管理（users）', () => {
  TEST('真实用户列表、搜索、筛选、XSS 转义与管理员删除保护', async ({ adminPage, consoleBaseURL, seeded }) => {
    await adminPage.goto(consoleUrl(consoleBaseURL, '/users'));
    await expect(adminPage.getByTestId('users-table')).toBeVisible();

    // 确认 XSS 特殊字符用户按纯文本渲染，不会生成真实的 <b> 元素
    const specialRow = visibleRow(adminPage, String(seeded.users.specialCharUser.id));
    await expect(specialRow).toBeVisible();
    await expect(specialRow).toContainText(seeded.users.specialCharUser.username);
    expect(await specialRow.locator('b').count()).toBe(0);

    // 管理员行删除按钮处于禁用保护
    await adminPage.getByTestId('users-role-filter').click();
    await adminPage.getByRole('option', { name: '管理员' }).click();
    await expect(adminPage).toHaveURL(/role=admin/);
    const adminRow = adminPage.locator('[data-row-id] >> visible=true').filter({ hasText: USERNAME }).first();
    await expect(adminRow).toBeVisible();
    await expect(adminRow.getByTestId('user-row-delete')).toBeDisabled();

    // 清除筛选后按状态筛选已停用用户
    await adminPage.getByRole('button', { name: '清除筛选' }).click();
    await expect(adminPage).not.toHaveURL(/role=admin/);

    await adminPage.getByTestId('users-status-filter').click();
    await adminPage.getByRole('option', { name: '已停用' }).click();
    await expect(adminPage).toHaveURL(/status=inactive/);
    await expect(visibleRow(adminPage, String(seeded.users.inactiveUser.id))).toBeVisible();

    await adminPage.getByRole('button', { name: '清除筛选' }).click();

    // 搜索框防抖与 URL 同步
    const searchReq = adminPage.waitForResponse(
      (res) =>
        res.url().includes('/api/admin/users') &&
        res.url().includes(`search=${encodeURIComponent(seeded.users.activePrimary.username)}`)
    );
    await adminPage.getByTestId('users-search').fill(seeded.users.activePrimary.username);
    await searchReq;
    await expect(adminPage).toHaveURL(new RegExp(`q=${encodeURIComponent(seeded.users.activePrimary.username)}`));
    await expect(visibleRow(adminPage, String(seeded.users.activePrimary.id))).toBeVisible();
  });

  TEST(
    '详情抽屉按需取回 API Key、日志纯文本转义与新建/编辑/充值/删除闭环',
    async ({ adminPage, consoleBaseURL, seeded }) => {
      await adminPage.goto(consoleUrl(consoleBaseURL, '/users'));
      await expect(adminPage.getByTestId('users-table')).toBeVisible();

      // 1. 打开特殊用户抽屉：验证默认掩码 + 按需取 Key + 日志 HTML 标签不执行
      let keyRequestCount = 0;
      adminPage.on('request', (req) => {
        if (req.url().endsWith(`/api/users/${seeded.users.specialCharUser.id}`) && req.method() === 'GET') {
          keyRequestCount += 1;
        }
      });

      await visibleRow(adminPage, String(seeded.users.specialCharUser.id))
        .getByText(seeded.users.specialCharUser.username)
        .click();
      await expect(adminPage.getByTestId('user-drawer')).toBeVisible();
      await expect(adminPage.getByTestId('user-drawer-key')).toHaveValue('••••••••••••••••');
      expect(keyRequestCount).toBe(0);

      await adminPage.getByTestId('user-drawer-key-show').click();
      await expect(adminPage.getByTestId('user-drawer-key-hide')).toBeVisible();
      expect(keyRequestCount).toBe(1);
      const fullKey = (await adminPage.getByTestId('user-drawer-key').inputValue()).trim();
      expect(fullKey.length).toBeGreaterThan(8);

      await adminPage.getByTestId('user-drawer-key-hide').click();
      await expect(adminPage.getByTestId('user-drawer-key')).toHaveValue(/…/);

      await adminPage.getByTestId('user-drawer-tab-logs').click();
      const logRow = adminPage.getByTestId('user-drawer-log-row').first();
      await expect(logRow).toBeVisible();
      await logRow.click();
      await expect(adminPage.getByTestId('user-drawer')).toContainText('<img src=x onerror=alert(1)>');
      expect(await adminPage.getByTestId('user-drawer').locator('img').count()).toBe(0);

      await adminPage.keyboard.press('Escape');
      await expect(adminPage.getByTestId('user-drawer')).toHaveCount(0);

      // 2. 新建用户 -> 编辑邮箱 -> 充值 100 -> 删除用户
      const createdName = `${seeded.prefix}crud_${Date.now().toString(36)}`;
      await adminPage.getByTestId('users-create').click();
      await expect(adminPage.getByTestId('quick-create-user-dialog')).toBeVisible();
      await adminPage.getByTestId('quick-create-username').fill(createdName);
      await adminPage.getByTestId('quick-create-credits').fill('50');

      const createResPromise = adminPage.waitForResponse(
        (res) => res.url().includes('/api/admin/users') && res.request().method() === 'POST'
      );
      await adminPage.getByTestId('quick-create-submit').click();
      const createRes = await createResPromise;
      expect(createRes.status()).toBe(201);
      const createdJson = (await createRes.json()) as { data: { id: number } };
      const createdId = createdJson.data.id;

      await expect(adminPage.getByTestId('quick-create-result')).toBeVisible();
      await adminPage.getByTestId('quick-create-result-close').click();

      const createdRow = visibleRow(adminPage, String(createdId));
      await expect(createdRow).toBeVisible();

      // 编辑该用户邮箱
      await createdRow.getByTestId('user-row-edit').click();
      await expect(adminPage.getByTestId('user-form-email')).toBeVisible();
      await expect(adminPage.getByTestId('user-form-submit')).toBeDisabled();
      const updatedEmail = `${createdName}@example.com`;
      await adminPage.getByTestId('user-form-email').fill(updatedEmail);

      const putReq = adminPage.waitForResponse(
        (res) => res.url().includes(`/api/admin/users/${createdId}`) && res.request().method() === 'PUT'
      );
      await adminPage.getByTestId('user-form-submit').click();
      expect((await putReq).status()).toBe(200);
      await expect(createdRow).toContainText(updatedEmail);

      // 充值 100 积分（50 -> 150）
      await createdRow.getByTestId('user-row-recharge').click();
      await adminPage.getByTestId('recharge-preset-100').click();
      const rechargeReq = adminPage.waitForResponse(
        (res) => res.url().includes(`/api/admin/users/${createdId}/credits`) && res.request().method() === 'POST'
      );
      await adminPage.getByTestId('recharge-submit').click();
      expect((await rechargeReq).status()).toBe(200);
      await expect(createdRow).toContainText('150');

      // 删除该测试用户
      await createdRow.getByTestId('user-row-delete').click();
      await expect(adminPage.getByTestId('delete-user-confirm')).toBeVisible();
      await expect(adminPage.getByTestId('delete-user-confirm-cancel')).toBeFocused();

      const deleteReq = adminPage.waitForResponse(
        (res) => res.url().includes(`/api/admin/users/${createdId}`) && res.request().method() === 'DELETE'
      );
      await adminPage.getByTestId('delete-user-confirm-confirm').click();
      expect((await deleteReq).status()).toBe(200);
      await expect(adminPage.locator(`[data-row-id="${createdId}"]`)).toHaveCount(0);
    }
  );

  TEST('用户管理页浅色与深色模式 axe 可访问性零严重违规', async ({ adminPage, consoleBaseURL, seeded }) => {
    expect(seeded.users.activePrimary.id).toBeGreaterThan(0);
    await adminPage.goto(consoleUrl(consoleBaseURL, '/users'));
    await expect(adminPage.getByTestId('users-table')).toBeVisible();
    await waitForRouteSettled(adminPage);

    await applyTheme(adminPage, 'light');
    await expectNoAxeViolations(adminPage, 'users-light');

    await applyTheme(adminPage, 'dark');
    await expectNoAxeViolations(adminPage, 'users-dark');
  });
});
