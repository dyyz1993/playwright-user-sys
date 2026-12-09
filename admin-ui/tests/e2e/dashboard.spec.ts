import { applyTheme, consoleUrl, expect, expectNoAxeViolations, TEST, waitForRouteSettled } from './fixtures';

TEST.describe('仪表盘（dashboard）', () => {
  TEST('首屏真实统计卡、最近会话与机器状态卡片正常展示并支持行跳转', async ({ adminPage, consoleBaseURL, seeded }) => {
    await adminPage.goto(consoleUrl(consoleBaseURL, '/dashboard'));

    await expect(adminPage.getByTestId('stat-active-sessions')).toBeVisible();
    await expect(adminPage.getByTestId('stat-online-machines')).toBeVisible();
    await expect(adminPage.getByTestId('stat-total-users')).toBeVisible();
    await expect(adminPage.getByTestId('stat-used-credits')).toBeVisible();
    await expect(adminPage.getByTestId('dashboard-updated-at')).toContainText(/更新于 \d{2}:\d{2}:\d{2}/);

    // 最近会话区存在造数会话，不出现 NaN / undefined / null
    const recentSessions = adminPage.getByTestId('dashboard-recent-sessions');
    await expect(recentSessions).toBeVisible();
    const rows = recentSessions.getByTestId('recent-session-row');
    await expect(rows.first()).toBeVisible();
    expect(await rows.count()).toBeGreaterThanOrEqual(6);

    // 机器状态区展示在线、繁忙与离线机器
    const machinesList = adminPage.getByTestId('dashboard-machines');
    await expect(machinesList).toBeVisible();
    await expect(machinesList).toContainText(seeded.machines.onlineHostname);
    await expect(machinesList).toContainText(seeded.machines.offlineHostname);

    const bodyText = await adminPage.locator('main').innerText();
    expect(bodyText).not.toMatch(/\b(NaN|undefined|Infinity)\b/);

    // 离线机器重启按钮禁用
    const offlineCard = adminPage.locator(
      `[data-testid="machine-card"][data-machine-id="${seeded.machines.offlineId}"]`
    );
    await expect(offlineCard.getByTestId('machine-restart')).toBeDisabled();

    // 手动刷新触发三类数据刷新并恢复按钮状态
    const statsRefresh = adminPage.waitForResponse(
      (res) => res.url().includes('/api/admin/dashboard/stats') && res.status() === 200
    );
    await adminPage.getByTestId('dashboard-refresh').click();
    await statsRefresh;
    await expect(adminPage.getByTestId('dashboard-refresh')).toBeEnabled();

    // 点击会话卡片/行可跳到会话详情抽屉
    await adminPage.getByTestId('dashboard-recent-sessions-all').click();
    await expect(adminPage).toHaveURL(/\/sessions$/);
  });

  TEST('快捷新建用户与快捷充值完整真后端链路', async ({ adminPage, consoleBaseURL, seeded }) => {
    await adminPage.goto(consoleUrl(consoleBaseURL, '/dashboard'));
    await expect(adminPage.getByTestId('stat-total-users')).toBeVisible();

    const uniqueSuffix = Date.now().toString(36);
    const createdUsername = `${seeded.prefix}dash_${uniqueSuffix}`;

    // 快捷新建用户
    await adminPage.getByTestId('dashboard-quick-create').click();
    await expect(adminPage.getByTestId('quick-create-user-dialog')).toBeVisible();
    const prefilledPassword = await adminPage.getByTestId('quick-create-password').inputValue();
    expect(prefilledPassword).toMatch(/^(?=.*[a-z])(?=.*[A-Z])(?=.*\d).{16}$/);

    await adminPage.getByTestId('quick-create-username').fill(createdUsername);
    const createResPromise = adminPage.waitForResponse(
      (res) => res.url().includes('/api/admin/users') && res.request().method() === 'POST'
    );
    await adminPage.getByTestId('quick-create-submit').click();
    const createRes = await createResPromise;
    expect(createRes.status()).toBe(201);

    await expect(adminPage.getByTestId('quick-create-result')).toBeVisible();
    await expect(adminPage.getByTestId('quick-create-result-password')).toHaveText(prefilledPassword);
    await expect(adminPage.getByTestId('quick-create-result-key')).not.toBeEmpty();
    await adminPage.getByTestId('quick-create-result-close').click();
    await expect(adminPage.getByTestId('quick-create-user-dialog')).toHaveCount(0);

    // 快捷充值：搜索并选择已有用户后充值 100 积分。
    // #166 改用共享 UserSelect：打开对话框后焦点在触发按钮（combobox）；点开弹层才出现搜索输入框；
    // 选中后焦点落到金额框（A2.11 第 6 条）；清除按钮是与触发按钮并排的独立按钮
    await adminPage.getByTestId('dashboard-quick-recharge').click();
    await expect(adminPage.getByTestId('quick-recharge-dialog')).toBeVisible();
    const rechargeTrigger = adminPage.getByTestId('quick-recharge-user').getByRole('combobox');
    await expect(rechargeTrigger).toBeFocused();
    await expect(rechargeTrigger).toHaveAccessibleName(/输入用户名或邮箱搜索/);
    await expect(adminPage.getByTestId('quick-recharge-amount')).toBeDisabled();
    await expect(adminPage.getByTestId('quick-recharge-submit')).toBeDisabled();

    const searchReq = adminPage.waitForResponse(
      (res) =>
        res.url().includes('/api/admin/users') &&
        res.url().includes(`search=${encodeURIComponent(seeded.users.activePrimary.username)}`)
    );
    await rechargeTrigger.click();
    const rechargeInput = adminPage.getByTestId('quick-recharge-user-input');
    await expect(rechargeInput).toBeFocused();
    await rechargeInput.fill(seeded.users.activePrimary.username);
    await searchReq;

    await adminPage.getByTestId(`quick-recharge-user-option-${seeded.users.activePrimary.id}`).click();
    // 选中后：焦点按 A2.11 落到金额框；触发按钮显示用户名；「当前余额」提示出现
    await expect(adminPage.getByTestId('quick-recharge-amount')).toBeFocused();
    await expect(rechargeTrigger).toHaveAccessibleName(new RegExp(seeded.users.activePrimary.username));
    await expect(adminPage.getByTestId('quick-recharge-selected')).toContainText('当前余额');
    await expect(adminPage.getByTestId('quick-recharge-amount')).toBeEnabled();

    await adminPage.getByTestId('quick-recharge-preset-100').click();
    await expect(adminPage.getByTestId('quick-recharge-amount')).toHaveValue('100');
    await adminPage.getByTestId('quick-recharge-reason').fill('E2E 仪表盘快捷充值');

    const rechargeReq = adminPage.waitForResponse(
      (res) =>
        res.url().includes(`/api/admin/users/${seeded.users.activePrimary.id}/credits`) &&
        res.request().method() === 'POST'
    );
    await adminPage.getByTestId('quick-recharge-submit').click();
    const rechargeRes = await rechargeReq;
    expect(rechargeRes.status()).toBe(200);
    await expect(adminPage.getByTestId('quick-recharge-dialog')).toHaveCount(0);

    // 清除已选用户：重新打开对话框选好人再点「清除选择」，焦点回到触发按钮（不能丢到 body），
    // 金额 / 提交回到禁用、触发按钮回到占位文案
    await adminPage.getByTestId('dashboard-quick-recharge').click();
    await expect(adminPage.getByTestId('quick-recharge-dialog')).toBeVisible();
    const clearTrigger = adminPage.getByTestId('quick-recharge-user').getByRole('combobox');
    await expect(clearTrigger).toBeFocused();
    const reSearchReq = adminPage.waitForResponse(
      (res) =>
        res.url().includes('/api/admin/users') &&
        res.url().includes(`search=${encodeURIComponent(seeded.users.activePrimary.username)}`)
    );
    await clearTrigger.click();
    const clearInput = adminPage.getByTestId('quick-recharge-user-input');
    await expect(clearInput).toBeFocused();
    await clearInput.fill(seeded.users.activePrimary.username);
    await reSearchReq;
    await adminPage.getByTestId(`quick-recharge-user-option-${seeded.users.activePrimary.id}`).click();
    await expect(adminPage.getByTestId('quick-recharge-amount')).toBeFocused();

    await adminPage.getByTestId('quick-recharge-user').getByRole('button', { name: '清除选择' }).click();
    await expect(clearTrigger).toBeFocused();
    await expect(clearTrigger).toHaveAccessibleName(/输入用户名或邮箱搜索/);
    await expect(adminPage.getByTestId('quick-recharge-amount')).toBeDisabled();
    await expect(adminPage.getByTestId('quick-recharge-submit')).toBeDisabled();

    // 清除后表单已重置：直接关得掉，不弹「放弃修改」确认
    await adminPage.getByTestId('quick-recharge-dialog').getByRole('button', { name: '关闭' }).click();
    await expect(adminPage.getByTestId('quick-recharge-dialog')).toHaveCount(0);
  });

  TEST('仪表盘浅色与深色模式 axe 可访问性零严重违规', async ({ adminPage, consoleBaseURL, seeded }) => {
    expect(seeded.users.activePrimary.id).toBeGreaterThan(0);
    await adminPage.goto(consoleUrl(consoleBaseURL, '/dashboard'));
    await expect(adminPage.getByTestId('stat-active-sessions')).toBeVisible();
    await expect(adminPage.getByTestId('dashboard-recent-sessions')).toBeVisible();
    await waitForRouteSettled(adminPage);

    await applyTheme(adminPage, 'light');
    await expectNoAxeViolations(adminPage, 'dashboard-light');

    await applyTheme(adminPage, 'dark');
    await expectNoAxeViolations(adminPage, 'dashboard-dark');
  });
});
