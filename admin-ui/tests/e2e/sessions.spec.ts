import type { Page } from '@playwright/test';
import {
  applyTheme,
  consoleUrl,
  expect,
  expectNoAxeViolations,
  hasMethod,
  hasQueryParam,
  TEST,
  visibleRow,
  waitForApi,
  waitForRouteSettled,
} from './fixtures';

const STATUS_LABELS = ['创建中', '进行中', '已断开', '已完成', '异常', '已过期'];
const SESSIONS_LIST = '/api/admin/sessions';

/**
 * 重新拉取会话列表并等它返回（造数后让页面看到最新数据，不用整页刷新）。
 * 页面把查过的筛选组合缓存 5 分钟，所以凡是需要「列表反映此刻数据」的地方都走这里，predicate 断言本次请求的查询参数。
 */
async function refreshSessions(page: Page, predicate: (url: URL) => boolean = () => true): Promise<void> {
  const listReq = waitForApi(page, SESSIONS_LIST, predicate);
  await page.getByTestId('session-refresh').click();
  await listReq;
}

TEST.describe('会话管理（sessions）', () => {
  // 对齐巡检刻度要等下一个刻度（最多 5 秒），断言段被巡检撞上时还会重新对齐重试，留足时间
  TEST.describe.configure({ timeout: 120_000 });

  TEST('真实会话列表、六种状态徽标、筛选与机器筛选联动', async ({ adminPage, consoleBaseURL, guard }) => {
    // 页面先加载好：依赖活跃会话的断言要放进两个后端巡检刻度之间（见 monitor-guard.ts），不把页面加载算进去。
    // 此时还没有任何会话（数据在下面现造），所以只等筛选栏
    await adminPage.goto(consoleUrl(consoleBaseURL, '/sessions'));
    await expect(adminPage.getByTestId('session-filter-bar')).toBeVisible();

    const live = await guard.freshLive(async (data) => {
      await refreshSessions(adminPage);
      await expect(visibleRow(adminPage, data.sessions.connectedId)).toBeVisible();

      // 六种状态均出现在当前列表里，且没有 NaN / undefined
      const mainText = await adminPage.locator('main').innerText();
      for (const label of STATUS_LABELS) {
        expect(mainText).toContain(label);
      }
      expect(mainText).not.toMatch(/\b(NaN|undefined|null)\b/);

      // 行内按钮口径：进行中有查看器和结束会话，已完成与已过期均无
      const connectedRow = visibleRow(adminPage, data.sessions.connectedId);
      await expect(connectedRow.getByTestId('session-row-viewer')).toBeVisible();
      await expect(connectedRow.getByTestId('session-row-release')).toBeVisible();
      for (const id of [...data.sessions.completedIds, data.sessions.expiredId]) {
        const row = visibleRow(adminPage, id);
        await expect(row.getByTestId('session-row-viewer')).toHaveCount(0);
        await expect(row.getByTestId('session-row-release')).toHaveCount(0);
      }

      // 按状态筛选「进行中」：请求带 status=active，列表里仍有这条进行中会话
      await adminPage.getByTestId('session-status-filter').click();
      await adminPage.getByRole('option', { name: '进行中' }).click();
      await expect(adminPage).toHaveURL(/status=active/);
      await refreshSessions(adminPage, hasQueryParam('status', 'active'));
      await expect(visibleRow(adminPage, data.sessions.connectedId)).toBeVisible();
    });

    // 清除筛选（从这里起不再依赖会话仍是活跃状态）
    const filterBar = adminPage.getByTestId('session-filter-bar');
    await filterBar.getByRole('button', { name: '清除筛选' }).click();
    await expect(adminPage).not.toHaveURL(/status=active/);

    // 按机器筛选：机器的在线状态会被机器巡检改写，同样现造一份再筛。
    // 下拉的机器候选列表会缓存 60 秒（useMachineOptions），等不到新造的机器，所以先整页刷新清掉缓存
    await guard.freshLive(async (data) => {
      await adminPage.reload();
      await expect(adminPage.getByTestId('session-filter-bar')).toBeVisible();

      await adminPage.getByTestId('session-machine-filter').click();
      await adminPage.getByRole('option', { name: data.machines.onlineHostname }).click();
      await expect(adminPage).toHaveURL(new RegExp(`machine=${encodeURIComponent(data.machines.onlineId)}`));
      await refreshSessions(adminPage, hasQueryParam('machineId', data.machines.onlineId));
      await expect(visibleRow(adminPage, data.sessions.connectedId)).toBeVisible();
    });

    await filterBar.getByRole('button', { name: '清除筛选' }).click();
    await expect(adminPage).not.toHaveURL(/machine=/);

    // 按用户名搜索：请求带 search、地址栏带 q
    const searchReq = waitForApi(adminPage, SESSIONS_LIST, hasQueryParam('search', live.user.username));
    await adminPage.getByTestId('session-search').fill(live.user.username);
    await searchReq;
    await expect(adminPage).toHaveURL(new RegExp(`q=${encodeURIComponent(live.user.username)}`));
  });

  TEST('会话详情抽屉、异常纯文本转义与释放进行中会话', async ({ adminPage, consoleBaseURL, guard }) => {
    await adminPage.goto(consoleUrl(consoleBaseURL, '/sessions'));
    await expect(adminPage.getByTestId('session-filter-bar')).toBeVisible();
    const drawer = adminPage.getByTestId('session-drawer');

    const live = await guard.freshLive(async (data) => {
      await refreshSessions(adminPage);
      await visibleRow(adminPage, data.sessions.connectedId).click();

      // 进行中会话：展示连接信息区块与查看器 / 结束会话
      await expect(drawer).toBeVisible();
      await expect(drawer.getByTestId('session-connection-info')).toBeVisible();
      await expect(drawer.getByTestId('session-drawer-viewer')).toBeVisible();
      await expect(drawer.getByTestId('session-drawer-release')).toBeVisible();

      // 结束会话：危险操作确认框，焦点落「取消」
      await drawer.getByTestId('session-drawer-release').click();
      const confirmDialog = adminPage.getByTestId('session-confirm-release');
      await expect(confirmDialog).toBeVisible();
      await expect(adminPage.getByTestId('session-confirm-release-cancel')).toBeFocused();

      const releaseReq = waitForApi(
        adminPage,
        `${SESSIONS_LIST}/${data.sessions.connectedId}/release`,
        hasMethod('POST')
      );
      await adminPage.getByTestId('session-confirm-release-confirm').click();
      expect((await releaseReq).status()).toBe(200);
      await expect(confirmDialog).toHaveCount(0);
      // 抽屉保持打开，状态转为已断开
      await expect(drawer).toBeVisible();
      await expect(drawer).toContainText('已断开');
    });

    await adminPage.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);

    // 异常会话（终态，不会被巡检改写）：error_message 按纯文本转义，没有连接信息区块
    await adminPage.goto(consoleUrl(consoleBaseURL, `/sessions?session=${live.sessions.errorId}`));
    await expect(drawer).toBeVisible();
    await expect(drawer).toContainText('<b>bold</b>');
    expect(await drawer.locator('b').count()).toBe(0);
    await expect(drawer.getByTestId('session-connection-info')).toHaveCount(0);

    await adminPage.keyboard.press('Escape');
    await expect(drawer).toHaveCount(0);
  });

  TEST('会话管理页浅色与深色模式 axe 可访问性零严重违规', async ({ adminPage, consoleBaseURL, seeded }) => {
    expect(seeded.users.activePrimary.id).toBeGreaterThan(0);
    await adminPage.goto(consoleUrl(consoleBaseURL, '/sessions'));
    await expect(adminPage.getByTestId('sessions-table')).toBeVisible();
    await waitForRouteSettled(adminPage);

    await applyTheme(adminPage, 'light');
    await expectNoAxeViolations(adminPage, 'sessions-light');

    await applyTheme(adminPage, 'dark');
    await expectNoAxeViolations(adminPage, 'sessions-dark');
  });
});
