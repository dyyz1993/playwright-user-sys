import type { Page } from '@playwright/test';
import {
  applyTheme,
  consoleUrl,
  dropFilesOn,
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

const FILES_LIST = '/api/files';
const FILES_UPLOAD = '/api/files/upload';
const TINY_PNG_BASE64 = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7Z0X8AAAAASUVORK5CYII=';

type UploadedFile = { filename: string; savedFilename: string; url: string; mimetype: string; size: number };

/** 通过页面上传一个文件：等上传接口返回、列表刷新完成，返回上传接口的结果 */
async function uploadThroughUi(page: Page, pick: () => Promise<void>): Promise<UploadedFile> {
  const uploadReq = waitForApi(page, FILES_UPLOAD, hasMethod('POST'));
  const listReq = waitForApi(page, FILES_LIST);
  await pick();
  const response = await uploadReq;
  expect(response.ok()).toBe(true);
  await listReq;
  return ((await response.json()) as { data: UploadedFile }).data;
}

/** 点某一行的「复制链接」：宽屏在行内，窄屏收在这一行的「更多」里 */
async function copyRowLink(page: Page, filename: string): Promise<void> {
  const row = page.locator('[data-row-id] >> visible=true').filter({ hasText: filename }).first();
  const direct = row.locator('[data-testid="files-row-copy"] >> visible=true').first();
  if (await direct.isVisible()) {
    await direct.click();
    return;
  }
  await row.getByRole('button', { name: '更多' }).click();
  await page.locator('[data-testid="files-row-copy"] >> visible=true').first().click();
}

TEST.describe('文件管理（files）', () => {
  TEST(
    '真实文件列表、选择与拖拽上传、图片缩略图与预览对话框、复制链接',
    async ({ adminPage, consoleBaseURL, seeded }) => {
      await adminPage.goto(consoleUrl(consoleBaseURL, '/files'));
      await expect(adminPage.getByTestId('files-upload-zone')).toBeVisible();
      const origin = new URL(adminPage.url()).origin;
      const taskPanel = adminPage.getByTestId('files-upload-task');
      await grantClipboard(adminPage);

      // 1. 选择上传一张 PNG（真实落盘；文件名带造数前缀，用例结束后随数据集清理）
      const pickedName = `${seeded.prefix}picked_${Date.now()}.png`;
      const picked = await uploadThroughUi(adminPage, () =>
        adminPage
          .getByTestId('files-upload-input')
          .setInputFiles({ name: pickedName, mimeType: 'image/png', buffer: Buffer.from(TINY_PNG_BASE64, 'base64') })
      );
      await expect(taskPanel).toContainText('上传成功');
      await expect(taskPanel.getByTestId('files-upload-open')).toHaveAttribute('rel', /noreferrer/);

      // 2. 拖拽上传：用 DataTransfer 向上传区派发 drop 事件
      const droppedName = `${seeded.prefix}dropped_${Date.now()}.txt`;
      const dropped = await uploadThroughUi(adminPage, () =>
        dropFilesOn(adminPage, '[data-testid="files-upload-zone"]', [
          { name: droppedName, mimeType: 'text/plain', content: 'dropped by e2e\n' },
        ])
      );
      await expect(taskPanel).toContainText('上传成功');

      // 列表按上传时间从新到旧：最新上传的排第一行
      const rows = adminPage.locator('[data-row-id] >> visible=true');
      await expect(rows.first()).toContainText(droppedName);

      // 3. 复制链接：剪贴板里是「当前站点的 origin + 文件地址」
      await copyRowLink(adminPage, droppedName);
      await expectClipboardText(adminPage, `${origin}${dropped.url}`);

      // 页面上没有任何删除控件（没有删除接口）
      await expect(adminPage.getByRole('button', { name: /删除/ })).toHaveCount(0);

      // 4. 图片缩略图与预览对话框：打开的是这一张，1 / 1，上一张 / 下一张都禁用
      const thumb = adminPage.locator('[data-testid="files-thumb"][data-kind="image"] >> visible=true').first();
      await expect(thumb).toBeVisible();
      await thumb.click();

      const preview = adminPage.getByTestId('files-preview');
      await expect(preview).toBeVisible();
      await expect(preview.getByTestId('files-preview-title')).toContainText(pickedName);
      await expect(preview.getByTestId('files-preview-img')).toBeVisible();
      await expect(preview.getByTestId('files-preview-pos')).toHaveText('1 / 1');
      await expect(preview.getByTestId('files-preview-prev')).toBeDisabled();
      await expect(preview.getByTestId('files-preview-next')).toBeDisabled();
      await expect(preview.getByTestId('files-preview-open')).toHaveAttribute('rel', /noreferrer/);

      // 对话框里的「复制链接」和行内复制是同一个绝对地址
      await preview.getByTestId('files-preview-copy').click();
      await expectClipboardText(adminPage, `${origin}${picked.url}`);

      // Esc 关闭后焦点回到打开它的缩略格
      await adminPage.keyboard.press('Escape');
      await expect(preview).toHaveCount(0);
      await expect(thumb).toBeFocused();
    }
  );

  TEST('非管理员访问文件管理返回 403，且没有发出文件列表请求', async ({ userPage, consoleBaseURL }) => {
    await expectForbiddenForUser(userPage, consoleBaseURL, '/files', FILES_LIST);
  });

  TEST('文件管理页浅色与深色模式 axe 可访问性零严重违规', async ({ adminPage, consoleBaseURL, seeded }) => {
    expect(seeded.users.activePrimary.id).toBeGreaterThan(0);
    await adminPage.goto(consoleUrl(consoleBaseURL, '/files'));
    await expect(adminPage.getByTestId('files-upload-zone')).toBeVisible();
    await waitForRouteSettled(adminPage);

    await applyTheme(adminPage, 'light');
    await expectNoAxeViolations(adminPage, 'files-light');

    await applyTheme(adminPage, 'dark');
    await expectNoAxeViolations(adminPage, 'files-dark');
  });
});
