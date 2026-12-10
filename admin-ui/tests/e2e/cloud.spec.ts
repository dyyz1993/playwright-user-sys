import type { Page } from '@playwright/test';
import {
  applyTheme,
  consoleUrl,
  expect,
  expectForbiddenForUser,
  expectNoAxeViolations,
  TEST,
  visibleRow,
  waitForApi,
  waitForRouteSettled,
} from './fixtures';
import {
  clearSeeded,
  DEFAULT_SEED_PREFIX,
  loginAsAdmin,
  resetCloudPricing,
  seedCloudDataset,
  type CloudDatasetResult,
} from './seed';

const OVERVIEW_API = '/api/admin/cloud/overview';
const USAGE_API = '/api/admin/cloud/usage';
const PRICING_API = '/api/admin/cloud/pricing';
const RECONCILIATION_API = '/api/admin/cloud/reconciliation';

/** 断言页面没有横向溢出（表格内部的滚动区除外：只量 body / main 的 scrollWidth） */
async function expectNoHorizontalOverflow(page: Page) {
  const metrics = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth,
    client: document.documentElement.clientWidth,
  }));
  expect(
    metrics.scroll,
    `页面出现横向溢出：scrollWidth=${metrics.scroll} > clientWidth=${metrics.client}`
  ).toBeLessThanOrEqual(metrics.client + 1);
}

TEST.describe('云端浏览器（cloud）', () => {
  let cloud: CloudDatasetResult;
  let prefix: string;

  TEST.beforeEach(async ({ playwright, baseURL }) => {
    // 每个用例独立前缀：现造现清，与其它用例 / 上一轮残留互不影响
    const origin = baseURL ?? 'http://localhost:3000';
    const api = await playwright.request.newContext({ baseURL: origin });
    await loginAsAdmin(api, {
      username: process.env.ADMIN_E2E_USERNAME ?? 'admin',
      password: process.env.ADMIN_E2E_PASSWORD ?? '',
    });
    prefix = `${DEFAULT_SEED_PREFIX}c${Date.now().toString(36)}_`;
    cloud = await seedCloudDataset(api, prefix);
    await api.dispose();
  });

  TEST.afterEach(async ({ playwright, baseURL }) => {
    const origin = baseURL ?? 'http://localhost:3000';
    const api = await playwright.request.newContext({ baseURL: origin });
    await loginAsAdmin(api, {
      username: process.env.ADMIN_E2E_USERNAME ?? 'admin',
      password: process.env.ADMIN_E2E_PASSWORD ?? '',
    });
    await clearSeeded(api, prefix).catch(() => {});
    await resetCloudPricing(api).catch(() => {});
    await api.dispose();
  });

  TEST('汇总卡 / 优先级条 / provider 表与造数一一对上；放置段一点筛流水', async ({ adminPage, consoleBaseURL }) => {
    const overviewSettled = waitForApi(adminPage, OVERVIEW_API);
    await adminPage.goto(consoleUrl(consoleBaseURL, '/cloud'));
    await overviewSettled;
    await waitForRouteSettled(adminPage);

    // 四张卡：8 个会话（在跑 1）、24 分 00 秒、$0.0370、$0.0220
    await expect(adminPage.getByTestId('cloud-card-sessions')).toContainText('8');
    await expect(adminPage.getByTestId('cloud-card-sessions')).toContainText('在跑 1');
    await expect(adminPage.getByTestId('cloud-card-seconds')).toContainText('24 分 00 秒');
    await expect(adminPage.getByTestId('cloud-card-cost')).toContainText('$0.037');
    await expect(adminPage.getByTestId('cloud-card-charged')).toContainText('$0.022');
    await expect(adminPage.getByTestId('cloud-card-cost')).toContainText('免费额度抵扣 600');

    // 优先级条：三档 + 两放置的人话总结一字不差（主力 2 / 扩容 1 / 兜底 5；auto 5、cloud_only 3）
    await expect(adminPage.getByTestId('cloud-priority-summary')).toHaveText(
      '主力档 2 个（25%）、扩容档 1 个（13%）、兜底档 5 个（63%）；其中 5 个是本地满了自动落到云端的，3 个是点名要云端的'
    );

    // provider 表：Cloudflare 单价 / 今日额度进度与出处；Hyperbrowser 没配额度 = 不限。
    // 今日已用的秒数是活的（在跑那一行按墙钟动态计），不断言具体数字
    const providerTable = adminPage.getByTestId('cloud-provider-table');
    await expect(providerTable).toBeVisible();
    const cfRow = providerTable.locator('[data-row-id="cloudflare"]');
    await expect(cfRow).toContainText('Cloudflare Browser Run');
    await expect(cfRow).toContainText('$0.09 / 小时');
    await expect(cfRow).toContainText('/ 600 秒');
    await expect(cfRow).toContainText('UTC 0 点重置');
    const hbRow = providerTable.locator('[data-row-id="hyperbrowser"]');
    await expect(hbRow).toContainText('不限');

    // 放置段一点生效：auto → 流水接口带 placement=auto、行数 5；再点取消
    const usageWithPlacement = waitForApi(adminPage, USAGE_API, (url) => url.searchParams.get('placement') === 'auto');
    await adminPage.getByTestId('cloud-placement-bars-segment-auto').click();
    await usageWithPlacement;
    // DataTable 同时渲染桌面 table 与移动卡片两套，行数断言只数可见的那套
    await expect(adminPage.locator('[data-testid="cloud-usage-table"] [data-row-id] >> visible=true')).toHaveCount(5);
    await adminPage.getByTestId('cloud-placement-bars-segment-auto').click();
    await expect(adminPage).toHaveURL(/\/cloud$/);
  });

  TEST('筛选：点账号和结束原因 chip 后流水行数与内容对上；点行开抽屉', async ({ adminPage, consoleBaseURL }) => {
    await adminPage.goto(consoleUrl(consoleBaseURL, '/cloud'));
    await waitForRouteSettled(adminPage);
    await expect(adminPage.getByTestId('cloud-usage-table')).toBeVisible();
    await expect(adminPage.locator('[data-testid="cloud-usage-table"] [data-row-id] >> visible=true')).toHaveCount(8);

    // 点账号：流水只剩这个造数用户的 8 行；URL 带 userId
    const usageWithUser = waitForApi(
      adminPage,
      USAGE_API,
      (url) => url.searchParams.get('userId') === String(cloud.user.id)
    );
    await adminPage.getByTestId('cloud-accounts').getByRole('button').first().click();
    await usageWithUser;
    await expect(adminPage).toHaveURL(new RegExp(`userId=${cloud.user.id}`));

    // 清掉账号筛选，点「空闲回收」chip：只剩 1 行
    await adminPage.getByTestId('cloud-accounts').getByRole('button').first().click();
    const usageWithReason = waitForApi(
      adminPage,
      USAGE_API,
      (url) => url.searchParams.get('endReason') === 'idle_timeout'
    );
    await adminPage.getByTestId('cloud-end-reason-idle_timeout').click();
    await usageWithReason;
    await expect(adminPage.locator('[data-testid="cloud-usage-table"] [data-row-id] >> visible=true')).toHaveCount(1);
    await expect(visibleRow(adminPage, cloud.usageIds[2] as number)).toContainText('空闲回收');

    // 点行开抽屉：在跑那行的三组字段
    const row = visibleRow(adminPage, cloud.usageIds[0] as number);
    // 当前筛选是 idle_timeout，先清掉再看在跑行
    await adminPage.getByTestId('cloud-end-reason-idle_timeout').click();
    await expect(adminPage.locator('[data-testid="cloud-usage-table"] [data-row-id] >> visible=true')).toHaveCount(8);
    await row.click();
    await expect(adminPage.getByTestId('cloud-usage-drawer-body')).toBeVisible();
    await expect(adminPage).toHaveURL(new RegExp('usage='));
    const who = adminPage.getByTestId('cloud-usage-drawer-who');
    // 分组标题在抽屉 body 上，KeyValueList 容器里只有字段
    await expect(adminPage.getByTestId('cloud-usage-drawer-body')).toContainText('这是谁在用');
    await expect(who).toContainText(`${prefix}sess-running`);
    await expect(who).toContainText('兜底');
    await expect(who).toContainText('自动兜底');
    const when = adminPage.getByTestId('cloud-usage-drawer-when');
    await expect(when).toContainText('已运行 45 秒（在跑）');
    const pricing = adminPage.getByTestId('cloud-usage-drawer-pricing');
    await expect(pricing).toContainText('$0.09 / 小时');
    await expect(pricing).toContainText('免费额度抵扣');
    await expect(adminPage.getByTestId('cloud-usage-copy-session')).toBeVisible();
  });

  TEST('改价目：表格和总览跟着变，操作日志能看到这一条', async ({ adminPage, consoleBaseURL }) => {
    await adminPage.goto(consoleUrl(consoleBaseURL, '/cloud'));
    await waitForRouteSettled(adminPage);

    const pricingSaved = waitForApi(
      adminPage,
      `${PRICING_API}/cloudflare`,
      (_url, request) => request.method() === 'PUT'
    );
    await adminPage.getByTestId('cloud-pricing-edit-cloudflare').click();
    const dialog = adminPage.getByTestId('cloud-pricing-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog).toContainText('只影响之后的新会话；已有流水的单价快照不会变');
    await expect(dialog.getByLabel('单价 / 小时')).toHaveValue('0.09');
    await dialog.getByLabel('单价 / 小时').fill('0.12');
    await dialog.getByTestId('cloud-pricing-save').click();
    await pricingSaved;

    // 表格里的单价变了
    await expect(adminPage.getByTestId('cloud-provider-table').locator('[data-row-id="cloudflare"]')).toContainText(
      '$0.12 / 小时'
    );

    // 操作日志页能看到这条改动（按动作名过滤）
    await adminPage.goto(
      consoleUrl(
        consoleBaseURL,
        '/logs?action=%E6%9B%B4%E6%96%B0%E4%BA%91%E7%AB%AF%E6%B5%8F%E8%A7%88%E5%99%A8%E4%BB%B7%E7%9B%AE'
      )
    );
    await waitForRouteSettled(adminPage);
    // details 只进详情不进表格列，表格里断言这条改动存在
    await expect(adminPage.getByTestId('logs-table')).toContainText('更新云端浏览器价目');
  });

  TEST('录入对账：保存后表格里立刻看到我们这边的数字和差额', async ({ adminPage, consoleBaseURL }) => {
    await adminPage.goto(consoleUrl(consoleBaseURL, '/cloud'));
    await waitForRouteSettled(adminPage);

    // 造数带来的两条：一致打勾、差额 -100 秒 / $0.01
    const matched = adminPage
      .getByTestId('cloud-reconciliation')
      .locator('[data-row-id]')
      .filter({ hasText: '一致期' });
    await expect(matched).toContainText('3,600 秒 / $0.09');
    await expect(matched).toContainText('0 秒');
    const mismatched = adminPage
      .getByTestId('cloud-reconciliation')
      .locator('[data-row-id]')
      .filter({ hasText: '有差额期' });
    await expect(mismatched).toContainText('-100 秒');
    await expect(mismatched).toContainText('$0.01');

    // 录入当月：从 cloudflare 行的「更新」打开（厂商已预选，避开下拉的键鼠交互）；厂商认 600 秒 / $0.02。
    // 我们记的由服务端按「该厂商的流水」算：cloudflare 6 行 = 1,080 秒 / $0.027（hyperbrowser 的 360 秒另算）
    // → 差额 480 秒 / $0.007
    // 造数的两条对账都是 cloudflare，「更新」按钮的 testId 相同，取第一行
    await adminPage.getByTestId('cloud-reconciliation-update-cloudflare').first().click();
    const dialog = adminPage.getByTestId('cloud-reconciliation-dialog');
    await expect(dialog).toBeVisible();
    await expect(dialog.getByRole('combobox')).toContainText('Cloudflare Browser Run');
    await dialog.getByLabel('对账期').fill(cloud.currentPeriod);
    await dialog.getByLabel('厂商认的秒数').fill('600');
    await dialog.getByLabel('厂商认的费用').fill('0.02');
    await dialog.getByLabel('备注').fill(`${prefix} 当月对账`);
    // 等响应的窗口从点保存前才开始：填表可能比 15 秒慢
    const saved = waitForApi(adminPage, RECONCILIATION_API, (_url, request) => request.method() === 'POST');
    await dialog.getByTestId('cloud-reconciliation-save').click();
    await saved;

    const currentRow = adminPage
      .getByTestId('cloud-reconciliation')
      .locator('[data-row-id]')
      .filter({ hasText: `${prefix} 当月对账` });
    await expect(currentRow).toContainText('1,080 秒 / $0.027');
    await expect(currentRow).toContainText('480 秒');
    await expect(currentRow).toContainText('$0.007');
  });

  TEST(
    '空态：区间里没有云端会话时给引导文案与去机器页的链接',
    async ({ playwright, baseURL, adminPage, consoleBaseURL }) => {
      const origin = baseURL ?? 'http://localhost:3000';
      const api = await playwright.request.newContext({ baseURL: origin });
      await loginAsAdmin(api, {
        username: process.env.ADMIN_E2E_USERNAME ?? 'admin',
        password: process.env.ADMIN_E2E_PASSWORD ?? '',
      });
      // 清掉整个前缀的数据集：区间里就没有任何云端会话了
      await clearSeeded(api, prefix);
      await api.dispose();

      await adminPage.goto(consoleUrl(consoleBaseURL, '/cloud'));
      await waitForRouteSettled(adminPage);
      await expect(adminPage.getByTestId('cloud-empty')).toBeVisible();
      await expect(adminPage.getByTestId('cloud-empty')).toContainText('允许使用云端浏览器');
      await expect(adminPage.getByTestId('cloud-empty')).toContainText('去机器页查看网关');
    }
  );

  TEST('普通用户访问 /cloud 是 403', async ({ userPage, consoleBaseURL }) => {
    await expectForbiddenForUser(userPage, consoleBaseURL, '/cloud', '/api/admin/cloud');
  });

  TEST('三个视口不横向溢出；浅色 / 深色各做一次 axe 扫描', async ({ adminPage, consoleBaseURL }) => {
    await adminPage.goto(consoleUrl(consoleBaseURL, '/cloud'));
    await waitForRouteSettled(adminPage);
    await expect(adminPage.getByTestId('cloud-usage-table')).toBeVisible();
    await expectNoHorizontalOverflow(adminPage);

    await applyTheme(adminPage, 'light');
    await expectNoAxeViolations(adminPage, 'cloud-light');
    await applyTheme(adminPage, 'dark');
    await expectNoAxeViolations(adminPage, 'cloud-dark');

    // 打开抽屉再扫一遍（覆盖抽屉的可达性）
    await visibleRow(adminPage, cloud.usageIds[0] as number).click();
    await expect(adminPage.getByTestId('cloud-usage-drawer-body')).toBeVisible();
    await expectNoAxeViolations(adminPage, 'cloud-drawer');
    await expectNoHorizontalOverflow(adminPage);
    // 地址栏状态可分享（刷新后抽屉还开着）
    await adminPage.reload();
    await waitForRouteSettled(adminPage);
    await expect(adminPage.getByTestId('cloud-usage-drawer-body')).toBeVisible();
  });

  TEST('手机视口：抽屉占满整屏且不横向溢出', async ({ adminPage, consoleBaseURL }) => {
    // mobile 项目才有 390 宽；桌面 / 平板项目跳过这条
    TEST.skip(!TEST.info().project.name.includes('mobile'), '仅手机视口');
    await adminPage.goto(consoleUrl(consoleBaseURL, '/cloud'));
    await waitForRouteSettled(adminPage);
    await expectNoHorizontalOverflow(adminPage);
    await visibleRow(adminPage, cloud.usageIds[0] as number).click();
    await expect(adminPage.getByTestId('cloud-usage-drawer-body')).toBeVisible();
    await expectNoHorizontalOverflow(adminPage);
  });

  TEST('URL 状态可分享：带筛选与抽屉参数刷新后保持', async ({ adminPage, consoleBaseURL }) => {
    await adminPage.goto(consoleUrl(consoleBaseURL, `/cloud?userId=${cloud.user.id}&endReason=idle_timeout`));
    await waitForRouteSettled(adminPage);
    await expect(adminPage.locator('[data-testid="cloud-usage-table"] [data-row-id] >> visible=true')).toHaveCount(1);
    await adminPage.reload();
    await waitForRouteSettled(adminPage);
    await expect(adminPage.locator('[data-testid="cloud-usage-table"] [data-row-id] >> visible=true')).toHaveCount(1);
  });
});
