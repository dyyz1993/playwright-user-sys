import type { Locator, Request } from '@playwright/test';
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

const LOGS_LIST = '/api/admin/operation-logs';
const LOGS_STATS = '/api/admin/operation-logs/stats';
/** 造数里塞进 details 的 XSS 样本：页面必须按纯文本展示 */
const XSS_TEXT = '<img src=x onerror=alert(1)>';

TEST.describe('操作日志（logs）', () => {
  TEST(
    '真实日志列表、搜索防抖、操作类型与日期范围筛选、行详情纯文本转义与 Esc 回焦',
    async ({ adminPage, consoleBaseURL, seeded }) => {
      // 一旦有脚本被注入执行，这里会记录下 alert 的内容
      const alerts: string[] = [];
      adminPage.on('dialog', async (dialog) => {
        alerts.push(dialog.message());
        await dialog.dismiss();
      });

      await adminPage.goto(consoleUrl(consoleBaseURL, '/logs'));
      await expect(adminPage.getByTestId('logs-table')).toBeVisible();
      await expect(adminPage.locator('[aria-busy="true"]')).toHaveCount(0);

      const mainText = await adminPage.locator('main').innerText();
      expect(mainText).not.toMatch(/\b(NaN|undefined|null)\b/);
      const filterBar = adminPage.getByTestId('logs-filter-bar');

      // 1. 搜索防抖：逐字输入期间不发请求，停顿后只发一次带 search 的列表请求（page=1），地址栏带 q，焦点不离开输入框
      const searchRequests: URL[] = [];
      const recordSearch = (request: Request) => {
        const url = new URL(request.url());
        if (url.pathname.endsWith(LOGS_LIST) && url.searchParams.has('search')) {
          searchRequests.push(url);
        }
      };
      adminPage.on('request', recordSearch);

      const keyword = seeded.users.activePrimary.username;
      const searchBox = adminPage.getByTestId('logs-search');
      await searchBox.pressSequentially(keyword, { delay: 70 });
      await expect(adminPage).toHaveURL(new RegExp(`q=${encodeURIComponent(keyword)}`));
      await adminPage.waitForTimeout(500);
      await expect(searchBox).toBeFocused();
      expect(searchRequests.map((url) => [url.searchParams.get('search'), url.searchParams.get('page')])).toEqual([
        [keyword, '1'],
      ]);

      // 删光后 q 从地址栏消失；页面把查过的筛选结果缓存 5 分钟（不会自动重取），刷新后的请求不再带 search
      await searchBox.fill('');
      await expect(adminPage).not.toHaveURL(/q=/);
      const clearedReq = waitForApi(adminPage, LOGS_LIST, (url) => !url.searchParams.has('search'));
      await adminPage.getByTestId('logs-refresh').click();
      await clearedReq;
      adminPage.off('request', recordSearch);

      // 2. 操作类型筛选：请求带 action=<所选项>，地址栏带 action=，表格只剩这一类日志
      const actionReq = waitForApi(adminPage, LOGS_LIST, hasQueryParam('action', 'UPDATE_USER'));
      await adminPage.getByTestId('logs-filter-action').click();
      await adminPage.getByRole('option', { name: /UPDATE_USER/ }).click();
      await actionReq;
      await expect(adminPage).toHaveURL(/action=UPDATE_USER/);

      const rows = adminPage.locator('[data-row-id] >> visible=true');
      const rowCount = await rows.count();
      expect(rowCount).toBeGreaterThanOrEqual(2);
      for (let index = 0; index < rowCount; index += 1) {
        await expect(rows.nth(index)).toContainText('UPDATE_USER');
      }

      // 3. 点行打开详情对话框：含 HTML 的 details 以文字形式可见，页面上没有新增 img，也没有弹出 alert
      const dialog = adminPage.getByTestId('logs-detail-dialog');
      let xssRow: Locator | null = null;
      for (let index = 0; index < rowCount; index += 1) {
        // 点第一格（时间）：行里还有链接和「更多」按钮，点它们不会打开详情
        await rows.nth(index).locator('td').first().click();
        await expect(dialog).toBeVisible();
        const details = dialog.getByTestId('logs-details-json');
        if (await details.isVisible()) {
          const text = await details.innerText();
          if (text.includes(XSS_TEXT)) {
            xssRow = rows.nth(index);
            break;
          }
        }
        await adminPage.keyboard.press('Escape');
        await expect(dialog).toHaveCount(0);
      }
      if (!xssRow) {
        throw new Error('UPDATE_USER 筛选结果里应有一行的详情带 XSS 样本');
      }

      // 只读的详情对话框：打开时焦点在右上角的关闭按钮上
      await expect(dialog.locator('[data-slot="dialog-close"]')).toBeFocused();
      await expect(dialog.getByTestId('logs-details-json')).toContainText(XSS_TEXT);
      expect(await dialog.locator('img').count()).toBe(0);
      expect(await adminPage.locator('img[src="x"]').count()).toBe(0);
      expect(alerts).toEqual([]);

      // Esc 关闭后焦点回到这一行
      await adminPage.keyboard.press('Escape');
      await expect(dialog).toHaveCount(0);
      await expect(xssRow).toBeFocused();

      // 4. 日期范围选「今天」：列表与 stats 请求都带 dateRange=today，地址栏带 dateRange=today
      const rangeListReq = waitForApi(adminPage, LOGS_LIST, hasQueryParam('dateRange', 'today'));
      const rangeStatsReq = waitForApi(adminPage, LOGS_STATS, hasQueryParam('dateRange', 'today'));
      await adminPage.getByTestId('logs-filter-range').click();
      await adminPage.getByRole('option', { name: '今天' }).click();
      await Promise.all([rangeListReq, rangeStatsReq]);
      await expect(adminPage).toHaveURL(/dateRange=today/);

      // 5. 清除筛选：action 与 dateRange 一并清掉，地址栏回到 /logs
      await filterBar.getByRole('button', { name: '清除筛选' }).click();
      await expect(adminPage).toHaveURL(/\/logs$/);
      await expect(adminPage.getByTestId('logs-table')).toBeVisible();
      expect(alerts).toEqual([]);
    }
  );

  TEST('非管理员访问操作日志返回 403，且没有发出操作日志接口请求', async ({ userPage, consoleBaseURL }) => {
    await expectForbiddenForUser(userPage, consoleBaseURL, '/logs', LOGS_LIST);
  });

  TEST('操作日志页浅色与深色模式 axe 可访问性零严重违规', async ({ adminPage, consoleBaseURL, seeded }) => {
    expect(seeded.users.activePrimary.id).toBeGreaterThan(0);
    await adminPage.goto(consoleUrl(consoleBaseURL, '/logs'));
    await expect(adminPage.getByTestId('logs-table')).toBeVisible();
    await waitForRouteSettled(adminPage);

    await applyTheme(adminPage, 'light');
    await expectNoAxeViolations(adminPage, 'logs-light');

    await applyTheme(adminPage, 'dark');
    await expectNoAxeViolations(adminPage, 'logs-dark');
  });
});
