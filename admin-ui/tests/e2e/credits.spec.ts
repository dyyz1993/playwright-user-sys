import {
  applyTheme,
  consoleUrl,
  expect,
  expectForbiddenForUser,
  expectNoAxeViolations,
  hasQueryParam,
  TEST,
  waitForApi,
  waitForRouteSettled,
} from './fixtures';

const HISTORY = '/api/admin/credits/history';
const USERS = '/api/admin/users';

/** 与页面同一口径的千分位格式（@/lib/format 的 formatNumber） */
const formatNumber = (value: number): string => new Intl.NumberFormat('zh-CN').format(value);

TEST.describe('积分明细（credits）', () => {
  TEST('真实积分明细列表、用户筛选、类型与日期范围筛选、排序切换', async ({ adminPage, consoleBaseURL, seeded }) => {
    await adminPage.goto(consoleUrl(consoleBaseURL, '/credits'));
    await expect(adminPage.getByTestId('credits-table')).toBeVisible();

    // 真实流水已渲染，且没有 NaN / undefined
    const rows = adminPage.locator('[data-row-id] >> visible=true');
    expect(await rows.count()).toBeGreaterThan(0);
    expect(await adminPage.locator('main').innerText()).not.toMatch(/\b(NaN|undefined|null)\b/);

    // 用 activeSecondary 做断言：它的会话被后端巡检结算时不会多扣点、不会多写流水，余额和流水条数是确定的
    // 页面把查过的筛选结果缓存 5 分钟（api/queries.ts 的 staleTime）：切回 5 分钟内查过的组合不会再发请求。
    // 所以回到旧组合时只断言地址栏，要看请求参数就点刷新按钮强制重取。
    const user = seeded.users.activeSecondary;
    const refresh = adminPage.getByTestId('credits-refresh');

    // 1. 用户筛选（UserSelect）：没选用户时可读名称含「全部用户」
    const userSelect = adminPage.getByRole('combobox', { name: /选择用户/ });
    await expect(userSelect).toHaveAccessibleName(/全部用户/);

    await userSelect.click();
    const searchInput = adminPage.getByTestId('credits-user-select-input');
    await expect(searchInput).toBeFocused();

    const userSearchReq = waitForApi(adminPage, USERS, hasQueryParam('search', user.username));
    await searchInput.fill(user.username);
    await userSearchReq;
    const option = adminPage.getByTestId(`credits-user-select-option-${user.id}`);
    await expect(option).toContainText(user.username);
    await expect(option).toContainText(formatNumber(240));

    const userFilterReq = waitForApi(adminPage, HISTORY, hasQueryParam('userId', String(user.id)));
    await option.click();
    await userFilterReq;

    // 下拉收起、焦点回到触发按钮；触发按钮显示用户名（不是「全部用户」），里面出现清除按钮
    await expect(searchInput).toHaveCount(0);
    await expect(userSelect).toBeFocused();
    await expect(userSelect).toHaveAccessibleName(new RegExp(user.username));
    await expect(adminPage).toHaveURL(new RegExp(`userId=${user.id}`));

    // 列表只剩这个用户的流水，共 3 条（充值 / 消耗 / 退还 各一条）
    await expect(rows).toHaveCount(3);
    for (const row of await rows.all()) {
      await expect(row.getByTestId('credits-row-user')).toHaveText(user.username);
    }

    // 2. 排序切换（「时间」表头）：desc → asc，请求带 sort=created_at&order=asc&page=1，地址栏出现 order=asc
    const sortHeader = adminPage.getByRole('button', { name: '时间', exact: true });
    const ascReq = waitForApi(
      adminPage,
      HISTORY,
      (url) => url.searchParams.get('sort') === 'created_at' && url.searchParams.get('order') === 'asc'
    );
    await sortHeader.click();
    await ascReq;
    expect(new URL((await ascReq).url()).searchParams.get('page')).toBe('1');
    await expect(adminPage).toHaveURL(/order=asc/);

    // 再点一次回到 desc：默认值不进地址栏；刷新后请求带 order=desc
    await sortHeader.click();
    await expect(adminPage).not.toHaveURL(/order=/);
    const descReq = waitForApi(adminPage, HISTORY, hasQueryParam('order', 'desc'));
    await refresh.click();
    await descReq;

    // 3. 类型筛选「充值」：请求带 action=recharge 和 page=1，只剩 1 条 +300
    const actionReq = waitForApi(
      adminPage,
      HISTORY,
      (url) => url.searchParams.get('action') === 'recharge' && url.searchParams.get('page') === '1'
    );
    await adminPage.getByTestId('credits-filter-action').click();
    await adminPage.getByRole('option', { name: '充值', exact: true }).click();
    await actionReq;
    await expect(adminPage).toHaveURL(/action=recharge/);
    await expect(rows).toHaveCount(1);
    await expect(rows.first()).toContainText('+300');

    // 4. 日期范围「本周」：请求带 dateRange=week&page=1，不带起止日期；地址栏有 dateRange=week
    const rangeReq = waitForApi(
      adminPage,
      HISTORY,
      (url) => url.searchParams.get('dateRange') === 'week' && url.searchParams.get('page') === '1'
    );
    await adminPage.getByTestId('credits-filter-range').click();
    await adminPage.getByRole('option', { name: '本周', exact: true }).click();
    await rangeReq;
    await expect(adminPage).toHaveURL(/dateRange=week/);
    const rangeRequestUrl = new URL((await rangeReq).url());
    expect(rangeRequestUrl.searchParams.has('startDate')).toBe(false);
    expect(rangeRequestUrl.searchParams.has('endDate')).toBe(false);

    // 5. 清除用户：地址栏去掉 userId，触发按钮回到「全部用户」；刷新后的请求不再带 userId。
    //    清除按钮是与触发按钮并排的独立按钮（#160），在 testId 容器里、combobox 外面
    const userSelectBox = adminPage.getByTestId('credits-user-select');
    await userSelectBox.getByRole('button', { name: '清除选择' }).click();
    // 清除按钮点了就卸载：焦点要回到触发按钮（combobox），不能丢到 body
    await expect(userSelectBox.getByRole('combobox')).toBeFocused();
    await expect(adminPage).not.toHaveURL(/userId=/);
    await expect(userSelect).toHaveAccessibleName(/全部用户/);
    const withoutUserReq = waitForApi(adminPage, HISTORY, (url) => !url.searchParams.has('userId'));
    await refresh.click();
    await withoutUserReq;

    // 6. 清除筛选：类型与日期一并清掉，地址栏回到 /credits
    await adminPage.getByTestId('credits-filter-bar').getByRole('button', { name: '清除筛选' }).click();
    await expect(adminPage).toHaveURL(/\/credits$/);
    await expect(adminPage.getByTestId('credits-table')).toBeVisible();
  });

  TEST('非管理员访问积分明细返回 403，且没有发出积分流水接口请求', async ({ userPage, consoleBaseURL }) => {
    await expectForbiddenForUser(userPage, consoleBaseURL, '/credits', HISTORY);
  });

  TEST('积分明细页浅色与深色模式 axe 可访问性零严重违规', async ({ adminPage, consoleBaseURL, seeded }) => {
    expect(seeded.users.activePrimary.id).toBeGreaterThan(0);
    await adminPage.goto(consoleUrl(consoleBaseURL, '/credits'));
    await expect(adminPage.getByTestId('credits-table')).toBeVisible();
    await waitForRouteSettled(adminPage);

    await applyTheme(adminPage, 'light');
    await expectNoAxeViolations(adminPage, 'credits-light');

    await applyTheme(adminPage, 'dark');
    await expectNoAxeViolations(adminPage, 'credits-dark');
  });
});
