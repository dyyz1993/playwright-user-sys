import fs from 'node:fs';
import path from 'node:path';
import type { Page } from '@playwright/test';
import {
  applyTheme,
  consoleUrl,
  expect,
  PASSWORD,
  TEST,
  USERNAME,
  waitForRouteSettled,
  type ThemeMode,
} from './fixtures';
import { createMonitorGuard } from './monitor-guard';
import { clearSeeded, loginAsAdmin, seedDefaultDataset, seedLiveDataset } from './seed';

type VisualPageId =
  | 'login'
  | 'dashboard'
  | 'users'
  | 'sessions'
  | 'machines'
  | 'logs'
  | 'credits'
  | 'storage'
  | 'files'
  | 'playground'
  | 'profile'
  | 'forbidden'
  | 'notfound';

type VisualPageSpec = {
  /** 视觉稿页面 id，对应渲染图文件名 <id>-<theme>-<width>.png */
  id: VisualPageId;
  /** 本 spec 输出文件名中的页面名 */
  pageName: string;
  /** 进入的路由路径（不含应用路由前缀） */
  route: string;
  /** 页面所需登录角色 */
  auth: 'guest' | 'admin' | 'user';
  /** 等待页面主内容可见的断言函数 */
  waitReady: (page: Page) => Promise<void>;
};

const VISUAL_PAGES: readonly VisualPageSpec[] = [
  {
    id: 'login',
    pageName: 'login',
    route: '/login',
    auth: 'guest',
    waitReady: async (page) => {
      await expect(page.getByTestId('login-card')).toBeVisible();
    },
  },
  {
    id: 'dashboard',
    pageName: 'dashboard',
    route: '/dashboard',
    auth: 'admin',
    waitReady: async (page) => {
      await expect(page.getByTestId('stat-active-sessions')).toBeVisible();
      await expect(page.getByTestId('dashboard-recent-sessions')).toBeVisible();
    },
  },
  {
    id: 'users',
    pageName: 'users',
    route: '/users',
    auth: 'admin',
    waitReady: async (page) => {
      await expect(page.getByTestId('users-table')).toBeVisible();
    },
  },
  {
    id: 'sessions',
    pageName: 'sessions',
    route: '/sessions',
    auth: 'admin',
    waitReady: async (page) => {
      await expect(page.getByTestId('session-stats')).toBeVisible();
      await expect(page.getByTestId('sessions-table')).toBeVisible();
    },
  },
  {
    id: 'machines',
    pageName: 'machines',
    route: '/machines',
    auth: 'admin',
    waitReady: async (page) => {
      await expect(page.getByTestId('machines-table')).toBeVisible();
    },
  },
  {
    id: 'logs',
    pageName: 'logs',
    route: '/logs',
    auth: 'admin',
    waitReady: async (page) => {
      await expect(page.getByTestId('logs-filter-bar')).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    },
  },
  {
    id: 'credits',
    pageName: 'credits',
    route: '/credits',
    auth: 'admin',
    waitReady: async (page) => {
      await expect(page.getByTestId('credits-filter-bar')).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    },
  },
  {
    id: 'storage',
    pageName: 'storage',
    route: '/storage',
    auth: 'admin',
    waitReady: async (page) => {
      await expect(page.getByTestId('storage-filter-bar')).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    },
  },
  {
    id: 'files',
    pageName: 'files',
    route: '/files',
    auth: 'admin',
    waitReady: async (page) => {
      await expect(page.getByTestId('files-upload-zone')).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    },
  },
  {
    id: 'playground',
    pageName: 'playground',
    route: '/playground',
    auth: 'admin',
    waitReady: async (page) => {
      await expect(page.getByTestId('playground-key-card')).toBeVisible();
      await expect(page.getByTestId('playground-endpoint-panel')).toBeVisible();
    },
  },
  {
    id: 'profile',
    pageName: 'profile',
    route: '/profile',
    auth: 'admin',
    waitReady: async (page) => {
      await expect(page.getByTestId('profile-key-reset')).toBeVisible();
      await expect(page.locator('[aria-busy="true"]')).toHaveCount(0);
    },
  },
  {
    id: 'forbidden',
    pageName: 'forbidden',
    route: '/users',
    auth: 'user',
    waitReady: async (page) => {
      await expect(page.getByTestId('forbidden-page')).toBeVisible();
    },
  },
  {
    id: 'notfound',
    pageName: 'notfound',
    route: '/no-such-page-visual',
    auth: 'admin',
    waitReady: async (page) => {
      await expect(page.getByTestId('not-found-page')).toBeVisible();
    },
  },
] as const;

const THEMES: readonly ThemeMode[] = ['light', 'dark'];
const COMPARE_WIDTHS = new Set<number>([1440, 390]);
const VISUAL_OUT_DIR = path.resolve(process.cwd(), 'test-results', 'visual');
const VISUAL_REPORT_PATH = path.join(VISUAL_OUT_DIR, 'visual-compare-report.json');
const VISUAL_SEED_PREFIX = 'e2e_vis_';

/**
 * 这三个页面的截图内容依赖「在线机器 / 活跃会话」，而它们会被后端定时巡检改写（见 monitor-guard.ts）。
 * 所以静态数据集不造机器和会话，截图前在两个巡检刻度之间现造一份活数据并刷新页面，
 * 让视觉稿并排对照图里的仪表盘 / 会话 / 机器状态和视觉稿（在线、进行中）处于同一口径。
 */
const LIVE_PAGES: Record<string, { refreshTestId: string }> = {
  dashboard: { refreshTestId: 'dashboard-refresh' },
  sessions: { refreshTestId: 'session-refresh' },
  machines: { refreshTestId: 'machine-refresh' },
};

/** 点页面自己的刷新按钮并等所有请求结束（不用整页刷新，省下安全窗口里的时间） */
async function refreshLivePage(page: Page, pageId: string): Promise<void> {
  const refreshTestId = LIVE_PAGES[pageId]?.refreshTestId;
  if (!refreshTestId) return;
  // 用程序触发点击：真用鼠标点完、指针停在按钮上时，刷新按钮的「刷新」悬停提示会一直挂着被截进图里
  await page.getByTestId(refreshTestId).evaluate((element) => (element as HTMLElement).click());
  await page.waitForLoadState('networkidle');
}

type ComparedEntry = {
  page: string;
  width: number;
  theme: ThemeMode;
  actual: string;
  reference: string;
  compare: string;
};

type MissingRefEntry = {
  page: string;
  width: number;
  theme: ThemeMode;
  expectedRef: string;
};

type TabletSkippedEntry = {
  page: string;
  width: number;
  theme: ThemeMode;
  actual: string;
};

type VisualCompareReport = {
  refDirConfigured: boolean;
  refDir: string | null;
  updatedAt: string;
  compared: ComparedEntry[];
  missingRefs: MissingRefEntry[];
  tabletSkipped: TabletSkippedEntry[];
};

function readReport(refDir: string | null): VisualCompareReport {
  if (fs.existsSync(VISUAL_REPORT_PATH)) {
    try {
      const parsed = JSON.parse(fs.readFileSync(VISUAL_REPORT_PATH, 'utf8')) as VisualCompareReport;
      return {
        refDirConfigured: Boolean(refDir),
        refDir,
        updatedAt: new Date().toISOString(),
        compared: Array.isArray(parsed.compared) ? parsed.compared : [],
        missingRefs: Array.isArray(parsed.missingRefs) ? parsed.missingRefs : [],
        tabletSkipped: Array.isArray(parsed.tabletSkipped) ? parsed.tabletSkipped : [],
      };
    } catch {
      // 文件损坏时重建干净结构
    }
  }
  return {
    refDirConfigured: Boolean(refDir),
    refDir,
    updatedAt: new Date().toISOString(),
    compared: [],
    missingRefs: [],
    tabletSkipped: [],
  };
}

function mergeReport(
  refDir: string | null,
  width: number,
  next: {
    compared: ComparedEntry[];
    missingRefs: MissingRefEntry[];
    tabletSkipped: TabletSkippedEntry[];
  }
): void {
  fs.mkdirSync(VISUAL_OUT_DIR, { recursive: true });
  const existing = readReport(refDir);
  const keepOtherWidth = <T extends { width: number }>(items: T[]) => items.filter((item) => item.width !== width);

  const merged: VisualCompareReport = {
    refDirConfigured: Boolean(refDir),
    refDir,
    updatedAt: new Date().toISOString(),
    compared: [...keepOtherWidth(existing.compared), ...next.compared],
    missingRefs: [...keepOtherWidth(existing.missingRefs), ...next.missingRefs],
    tabletSkipped: [...keepOtherWidth(existing.tabletSkipped), ...next.tabletSkipped],
  };
  fs.writeFileSync(VISUAL_REPORT_PATH, `${JSON.stringify(merged, null, 2)}\n`, 'utf8');
}

/** 用浏览器 <canvas> 把左（新后台截图）与右（视觉稿）左右拼接成 PNG，短图底部留白 */
async function stitchSideBySide(
  composerPage: Page,
  leftPngPath: string,
  rightPngPath: string,
  outPngPath: string
): Promise<void> {
  const leftDataUrl = `data:image/png;base64,${fs.readFileSync(leftPngPath).toString('base64')}`;
  const rightDataUrl = `data:image/png;base64,${fs.readFileSync(rightPngPath).toString('base64')}`;

  const mergedBase64 = await composerPage.evaluate(
    async ({ leftSrc, rightSrc }) => {
      const loadImage = (src: string) =>
        new Promise<HTMLImageElement>((resolve, reject) => {
          const img = new Image();
          img.onload = () => resolve(img);
          img.onerror = () => reject(new Error('图片解码失败'));
          img.src = src;
        });

      const [leftImg, rightImg] = await Promise.all([loadImage(leftSrc), loadImage(rightSrc)]);
      const gap = 16;
      const totalWidth = leftImg.naturalWidth + gap + rightImg.naturalWidth;
      const totalHeight = Math.max(leftImg.naturalHeight, rightImg.naturalHeight);

      const canvas = document.createElement('canvas');
      canvas.width = totalWidth;
      canvas.height = totalHeight;
      const ctx = canvas.getContext('2d');
      if (!ctx) throw new Error('无法创建 2D canvas 上下文');

      ctx.fillStyle = '#ffffff';
      ctx.fillRect(0, 0, totalWidth, totalHeight);
      ctx.drawImage(leftImg, 0, 0);
      ctx.fillStyle = '#e5e7eb';
      ctx.fillRect(leftImg.naturalWidth, 0, gap, totalHeight);
      ctx.drawImage(rightImg, leftImg.naturalWidth + gap, 0);

      const dataUrl = canvas.toDataURL('image/png');
      return dataUrl.slice(dataUrl.indexOf(',') + 1);
    },
    { leftSrc: leftDataUrl, rightSrc: rightDataUrl }
  );

  fs.writeFileSync(outPngPath, Buffer.from(mergedBase64, 'base64'));
}

TEST.describe('视觉截图矩阵与视觉稿并排对照（visual）', () => {
  TEST.setTimeout(240_000);

  TEST(
    '13 个页面 × 当前视口 × 浅/深色全图截取与视觉稿左右拼图',
    async ({ browser, playwright, baseURL, consoleBaseURL }, testInfo) => {
      const origin = baseURL ?? 'http://localhost:3000';
      const refDirRaw = process.env.ADMIN_VISUAL_REF_DIR?.trim() ?? '';
      const refDir = refDirRaw ? path.resolve(refDirRaw) : null;
      fs.mkdirSync(VISUAL_OUT_DIR, { recursive: true });

      const viewport = testInfo.project.use.viewport ?? { width: 1440, height: 900 };
      const width = viewport.width;

      // 准备带真实数据的独立造数集合（含用户、积分、操作日志与上传文件；机器与会话在截图前现造，见 LIVE_PAGES）
      const api = await playwright.request.newContext({ baseURL: origin });
      await loginAsAdmin(api, { username: USERNAME, password: PASSWORD });
      await clearSeeded(api, VISUAL_SEED_PREFIX);
      const dataset = await seedDefaultDataset(api, {
        prefix: VISUAL_SEED_PREFIX,
        includeFiles: true,
        includeLive: false,
      });
      const guard = createMonitorGuard(api, `${VISUAL_SEED_PREFIX}live_`);
      const seedLiveForVisual = (prefix: string) =>
        seedLiveDataset(api, {
          prefix,
          userIds: [dataset.users.activePrimary.id, dataset.users.activeSecondary.id, dataset.users.chineseUser.id],
        });

      const contextOptions = {
        baseURL: origin,
        viewport,
        deviceScaleFactor: 1,
        isMobile: testInfo.project.use.isMobile ?? false,
        hasTouch: testInfo.project.use.hasTouch ?? false,
      };

      const guestContext = await browser.newContext(contextOptions);
      const adminContext = await browser.newContext(contextOptions);
      const userContext = await browser.newContext(contextOptions);
      const composerContext = await browser.newContext({ viewport: { width: 800, height: 600 } });

      const compared: ComparedEntry[] = [];
      const missingRefs: MissingRefEntry[] = [];
      const tabletSkipped: TabletSkippedEntry[] = [];

      try {
        await loginAsAdmin(adminContext.request, { username: USERNAME, password: PASSWORD });
        await loginAsAdmin(userContext.request, {
          username: dataset.users.activePrimary.username,
          password: dataset.users.activePrimary.password,
        });

        const guestPage = await guestContext.newPage();
        const adminPage = await adminContext.newPage();
        const userPage = await userContext.newPage();
        const composerPage = await composerContext.newPage();
        await composerPage.setContent('<!doctype html><html><body></body></html>');

        const pageForAuth = (auth: VisualPageSpec['auth']) => {
          if (auth === 'guest') return guestPage;
          if (auth === 'user') return userPage;
          return adminPage;
        };

        for (const spec of VISUAL_PAGES) {
          const targetPage = pageForAuth(spec.auth);

          for (const theme of THEMES) {
            await targetPage.emulateMedia({ colorScheme: theme });
            await targetPage.goto(consoleUrl(consoleBaseURL, spec.route), { waitUntil: 'networkidle' });

            const actualName = `${spec.pageName}-${width}-${theme}.png`;
            const actualPath = path.join(VISUAL_OUT_DIR, actualName);
            const waitAndScreenshot = async () => {
              await spec.waitReady(targetPage);
              await waitForRouteSettled(targetPage);
              // 截图前清掉悬停与焦点带来的提示：切主题后指针停在顶栏附近会带出「搜索」提示；
              // 手动刷新完成后页面会把焦点放回刷新按钮，焦点又会弹出「刷新」提示
              await targetPage.evaluate(() => {
                const active = document.activeElement;
                if (active instanceof HTMLElement && active !== document.body) {
                  active.blur();
                }
              });
              await targetPage.mouse.move(1, 1);
              await targetPage.waitForTimeout(150);
              await targetPage.screenshot({ path: actualPath, fullPage: true });
              expect(fs.existsSync(actualPath), `截图文件应存在：${actualName}`).toBe(true);
            };

            if (spec.auth === 'admin' && LIVE_PAGES[spec.id]) {
              // 主题切换等准备工作先做完；现造活数据 → 刷新页面 → 截图整体放在两个巡检刻度之间。
              // 对齐失败时退回按现状截图（视觉对照不因此失败）
              await expect(targetPage.getByTestId('topbar-theme-trigger')).toBeVisible();
              await applyTheme(targetPage, theme);
              const captureLive = async () => {
                await refreshLivePage(targetPage, spec.id);
                await waitAndScreenshot();
              };
              await guard.fresh(seedLiveForVisual, captureLive).catch(async (error: unknown) => {
                console.warn(`巡检刻度对齐失败，按当前数据截图 ${spec.id}: ${String(error).split('\n')[0]}`);
                await captureLive();
              });
            } else {
              await spec.waitReady(targetPage);
              await applyTheme(targetPage, theme);
              await waitAndScreenshot();
            }

            if (!COMPARE_WIDTHS.has(width)) {
              tabletSkipped.push({
                page: spec.id,
                width,
                theme,
                actual: actualName,
              });
              continue;
            }

            if (!refDir) {
              continue;
            }

            const refName = `${spec.id}-${theme}-${width}.png`;
            const refPath = path.join(refDir, refName);
            if (!fs.existsSync(refPath)) {
              missingRefs.push({
                page: spec.id,
                width,
                theme,
                expectedRef: refName,
              });
              continue;
            }

            const compareName = `${spec.pageName}-${width}-${theme}-compare.png`;
            const comparePath = path.join(VISUAL_OUT_DIR, compareName);
            await stitchSideBySide(composerPage, actualPath, refPath, comparePath);
            expect(fs.existsSync(comparePath), `并排对照图应存在：${compareName}`).toBe(true);

            compared.push({
              page: spec.id,
              width,
              theme,
              actual: actualName,
              reference: refName,
              compare: compareName,
            });
          }
        }

        mergeReport(refDir, width, { compared, missingRefs, tabletSkipped });
      } finally {
        await Promise.all([
          guestContext.close().catch(() => {}),
          adminContext.close().catch(() => {}),
          userContext.close().catch(() => {}),
          composerContext.close().catch(() => {}),
        ]);
        await clearSeeded(api, VISUAL_SEED_PREFIX).catch(() => {});
        await api.dispose();
      }
    }
  );
});
