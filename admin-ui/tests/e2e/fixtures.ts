import AxeBuilder from '@axe-core/playwright';
import { test as base, expect, type Page, type Request, type Response } from '@playwright/test';
import { clearSeeded, DEFAULT_SEED_PREFIX, loginAsAdmin, seedDefaultDataset, type DefaultDatasetResult } from './seed';
import { createMonitorGuard, type MonitorGuard } from './monitor-guard';

export const USERNAME = process.env.ADMIN_E2E_USERNAME ?? 'admin';
// 不写兜底密码：本地或远端跑时通过环境变量 ADMIN_E2E_PASSWORD 传入
export const PASSWORD = process.env.ADMIN_E2E_PASSWORD ?? '';

/** worker 进程的启动时刻（毫秒）；巡检护栏造数前缀用它保证跨 worker 唯一 */
const workerStartTs = Date.now();
let guardSeq = 0;

export type ThemeMode = 'light' | 'dark';

type AdminE2EFixtures = {
  /** 全目录唯一出现控制台路由前缀的地方（下面拼 URL 的那一行），切换路由前缀时只改这一处 */
  consoleBaseURL: string;
  /** 已通过真实登录接口拿到管理员 Cookie 的页面上下文 */
  adminPage: Page;
  /** 已造好默认数据集（前缀 e2e_）并在用例结束后自动清理 */
  seeded: DefaultDatasetResult;
  /** 已用造数的普通用户（seeded.users.activePrimary）登录的页面上下文，用于 403 与普通用户视角 */
  userPage: Page;
  /** 巡检护栏：依赖在线机器 / 活跃会话的断言段放在两个后端巡检刻度之间执行，见 monitor-guard.ts */
  guard: MonitorGuard;
};

export const TEST = base.extend<AdminE2EFixtures>({
  consoleBaseURL: async ({ baseURL }, provide) => {
    // F-13 切换后新后台在 /admin/；/console/* 由管理端 308 到 /admin/*
    await provide(`${baseURL ?? 'http://localhost:3000'}/admin`);
  },

  adminPage: async ({ browser, baseURL }, provide) => {
    const origin = baseURL ?? 'http://localhost:3000';
    const context = await browser.newContext({ baseURL: origin });
    await loginAsAdmin(context.request, { username: USERNAME, password: PASSWORD });
    const page = await context.newPage();
    await provide(page);
    await context.close();
  },

  seeded: async ({ playwright, baseURL }, provide) => {
    const origin = baseURL ?? 'http://localhost:3000';
    const api = await playwright.request.newContext({ baseURL: origin });
    await loginAsAdmin(api, { username: USERNAME, password: PASSWORD });
    await clearSeeded(api, DEFAULT_SEED_PREFIX);
    const dataset = await seedDefaultDataset(api, { prefix: DEFAULT_SEED_PREFIX, includeFiles: false });
    try {
      await provide(dataset);
    } finally {
      await clearSeeded(api, DEFAULT_SEED_PREFIX).catch(() => {});
      await api.dispose();
    }
  },

  userPage: async ({ browser, baseURL, seeded }, provide) => {
    const origin = baseURL ?? 'http://localhost:3000';
    const context = await browser.newContext({ baseURL: origin });
    await loginAsAdmin(context.request, {
      username: seeded.users.activePrimary.username,
      password: seeded.users.activePrimary.password,
    });
    const page = await context.newPage();
    await provide(page);
    await context.close();
  },

  guard: async ({ playwright, baseURL }, provide) => {
    const origin = baseURL ?? 'http://localhost:3000';
    const api = await playwright.request.newContext({ baseURL: origin });
    await loginAsAdmin(api, { username: USERNAME, password: PASSWORD });
    // 每个用例一个独立前缀：现造现清，和别的用例、上一轮跑剩下的数据都互不影响。
    // 序号 + 启动时刻已足够唯一（同一 worker 内串行、跨 worker 有毫秒戳）；不用随机数（CodeQL 会报不安全随机数）
    const unique = `mg${(guardSeq += 1).toString(36)}${workerStartTs.toString(36)}`;
    const guard = createMonitorGuard(api, `e2e_mg_${unique}_`);
    try {
      await provide(guard);
    } finally {
      await guard.cleanup().catch(() => {});
      await api.dispose();
    }
  },
});

export { expect };

/** 拼出新后台内的页面地址（唯一通过 consoleBaseURL 拼接，各 spec 不直接写路径前缀） */
export function consoleUrl(consoleBaseURL: string, routePath: string): string {
  const normalized = routePath.startsWith('/') ? routePath : `/${routePath}`;
  return `${consoleBaseURL}${normalized}`;
}

/** 获取不带 origin 的前缀路径（用于校验 URL pathname） */
export function consolePathname(consoleBaseURL: string, routePath: string): string {
  const full = new URL(consoleUrl(consoleBaseURL, routePath));
  return `${full.pathname}${full.search}`;
}

/** 切到指定主题（浅色/深色），同时同步 emulateMedia 并在必要时点击顶栏主题菜单 */
export async function applyTheme(page: Page, theme: ThemeMode): Promise<void> {
  await page.emulateMedia({ colorScheme: theme });
  const trigger = page.getByTestId('topbar-theme-trigger');
  if (await trigger.isVisible().catch(() => false)) {
    const isDarkNow = await page.evaluate(() => document.documentElement.classList.contains('dark'));
    if ((theme === 'dark') !== isDarkNow) {
      await trigger.click();
      await page.getByTestId(`theme-option-${theme}`).click();
      // 等主题菜单完全关闭（含退出动画）再往下走：菜单还在时 Radix 会给应用根节点加 aria-hidden，
      // 紧接着跑 axe 会报 aria-hidden-focus（测试机负载高时动画变慢，这个竞态真的撞到过）
      await page.getByTestId(`theme-option-${theme}`).waitFor({ state: 'detached' });
    }
  } else {
    // 登录页等无顶栏页面：ThemeProvider 在默认 preference=system 下跟随 colorScheme；
    // 若先前写入了不同偏好，通过页面上下文触发 storage 或依赖 colorScheme
    await page.evaluate((target) => {
      document.documentElement.classList.toggle('dark', target === 'dark');
    }, theme);
  }
  await expect
    .poll(async () => page.evaluate(() => document.documentElement.classList.contains('dark')))
    .toBe(theme === 'dark');
}

/** 等待路由进度条收起（RouteProgress 约 420ms 收起）并确保字体与渲染稳定 */
export async function waitForRouteSettled(page: Page): Promise<void> {
  const progress = page.locator('[role="progressbar"][aria-label="页面切换中"]');
  await progress.waitFor({ state: 'detached', timeout: 3_000 }).catch(() => {});
  await page.waitForTimeout(480);
  await page.evaluate(async () => {
    if (document.fonts && document.fonts.ready) {
      await document.fonts.ready;
    }
  });
}

/** 在移动端或桌面端定位行/卡片元素（DataTable 同时渲染 desktop table 与 mobile ul，取当前可见项） */
export function visibleRow(page: Page, rowId: string | number) {
  return page.locator(`[data-row-id="${rowId}"] >> visible=true`).first();
}

/**
 * 等「有限的」CSS 过渡 / 动画放完（颜色过渡改版式期间 axe 读到的是中间插值色）。
 * 背景：applyTheme 切深色只等主题菜单卸载和 <html> 挂上 dark 类，而按钮/卡片带着
 * transition-all / transition-colors（默认 150ms），紧接着跑 axe 的 color-contrast 会偶发读到
 * 过渡半路的颜色，误报 serious 级 color-contrast 违规（CI 上 mobile 项目 dashboard-dark 撞过：
 * 第 1 行页脚两个按钮 ×2；同一份代码在测试机上全量 114/114 通过，纯时序竞态）。
 * - 必须跳过无限循环的动画（加载图标 animate-spin、骨架屏 animate-pulse 等，
 *   effect.getTiming().iterations === Infinity），否则永远等不完；
 * - 兜底上限 2 秒：超时也继续扫，宁可漏等也不能把用例挂死。
 */
async function waitForFiniteCssAnimationsSettled(page: Page, timeoutMs = 2_000): Promise<void> {
  await page.evaluate(async (limit) => {
    const deadline = performance.now() + limit;
    while (performance.now() < deadline) {
      // document.getAnimations() 覆盖进行中的 CSS transition / animation（含伪元素），
      // 任何来源的过渡（切主题、弹层开合、骨架屏退场……）都能等到，而不是只等某个固定元素
      const finite = document
        .getAnimations()
        .filter((a) => a.effect?.getTiming().iterations !== Number.POSITIVE_INFINITY);
      if (finite.length === 0) return;
      // finished 在动画被取消（元素卸载等）时会 reject，吞掉即可；race 上兜底时限：
      // paused（animation-play-state: paused）或超长时长的「有限」动画永远等不到 finished，
      // 这一轮最多等到兜底时限，超时就返回去扫——宁可漏等也不能把用例挂住
      const remaining = deadline - performance.now();
      await Promise.race([
        Promise.all(finite.map((a) => a.finished.catch(() => undefined))),
        new Promise<void>((resolve) => {
          setTimeout(resolve, Math.max(0, remaining));
        }),
      ]);
    }
  }, timeoutMs);
}

/** 在页面上运行 axe-core，断言 critical 与 serious 违规数为 0（失败时每条违规一行：级别、规则、说明、命中元素） */
export async function expectNoAxeViolations(page: Page, label: string): Promise<void> {
  // 扫描前先等颜色过渡放完，避免 axe 的 color-contrast 读到过渡半路的插值色（见上函数注释）
  await waitForFiniteCssAnimationsSettled(page);
  const results = await new AxeBuilder({ page }).analyze();
  const severe = results.violations.filter((v) => v.impact === 'critical' || v.impact === 'serious');
  const lines = severe.map((violation) => {
    const targets = [...new Set(violation.nodes.map((node) => node.target.join(' ')))];
    const shown = targets.slice(0, 4).join(' | ');
    return `[${violation.impact}] ${violation.id} ×${violation.nodes.length}: ${violation.help} → ${shown}${targets.length > 4 ? ' | …' : ''}`;
  });
  await expect(
    lines,
    `axe 扫描发现严重可访问性违规（${label}）；规则说明见 https://dequeuniversity.com/rules/axe/4.14/<规则名>\n`
  ).toEqual([]);
}

/**
 * 等页面发出并收到某个接口的响应：pathname 以 path 结尾（/api/admin/sessions 不会误匹配 /stats），
 * predicate 再按查询参数、方法等筛选。返回响应，供读取状态码或请求体。
 */
export function waitForApi(
  page: Page,
  path: string,
  predicate: (url: URL, request: Request) => boolean = () => true
): Promise<Response> {
  return page.waitForResponse((response) => {
    if (!new URL(response.url()).pathname.endsWith(path)) {
      return false;
    }
    return predicate(new URL(response.url()), response.request());
  });
}

/** 接口查询参数断言：某个参数等于给定值（null 表示不带这个参数） */
export const hasQueryParam =
  (name: string, value: string | null) =>
  (url: URL): boolean =>
    url.searchParams.get(name) === value;

/** 接口方法断言 */
export const hasMethod =
  (method: string) =>
  (_url: URL, request: Request): boolean =>
    request.method() === method;

/**
 * 普通用户打开一个管理页：显示 403 页（地址以 /403 结尾），且期间没有发出该页的管理接口请求。
 */
export async function expectForbiddenForUser(
  userPage: Page,
  consoleBaseURL: string,
  route: string,
  forbiddenApiPath: string
): Promise<void> {
  const hits: string[] = [];
  const record = (request: Request) => {
    if (new URL(request.url()).pathname.includes(forbiddenApiPath)) {
      hits.push(request.url());
    }
  };
  userPage.on('request', record);
  try {
    await userPage.goto(consoleUrl(consoleBaseURL, route));
    await expect(userPage.getByTestId('forbidden-page')).toBeVisible();
    await expect(userPage.getByRole('heading', { name: '没有权限' })).toBeVisible();
    await expect(userPage).toHaveURL(/\/403$/);
    // 等网络空闲：给可能在路由守卫之后才发出的请求留出时间，再断言确实没发
    await userPage.waitForLoadState('networkidle');
    expect(hits, `普通用户打开 ${route} 时不应请求 ${forbiddenApiPath}`).toEqual([]);
  } finally {
    userPage.off('request', record);
  }
}

/** 打开侧栏底部账号菜单（移动端先打开导航抽屉） */
export async function openUserAccountMenu(page: Page, projectName: string): Promise<void> {
  if (projectName === 'mobile') {
    const openMenuBtn = page.getByRole('button', { name: '打开导航菜单' });
    if (await openMenuBtn.isVisible()) {
      await openMenuBtn.click();
    }
  }
  const userMenuTrigger = page.locator('[data-testid="sidebar-user-menu"] >> visible=true').first();
  await expect(userMenuTrigger).toBeVisible();
  await userMenuTrigger.click();
}

/**
 * 给当前页面所在源授予剪贴板读写权限（验证「复制」类按钮的真实结果）。
 * 真后端跑在 127.0.0.1 / localhost 上，是安全上下文；headless Chromium 的剪贴板在进程内，不会碰系统剪贴板。
 */
export async function grantClipboard(page: Page): Promise<void> {
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(page.url()).origin });
}

/** 读出剪贴板文本（先调 grantClipboard 授权） */
export async function readClipboardText(page: Page): Promise<string> {
  return page.evaluate(() => navigator.clipboard.readText());
}

/** 断言剪贴板文本：写入是异步的，轮询到期望值为止 */
export async function expectClipboardText(page: Page, expected: string): Promise<void> {
  await expect
    .poll(async () => (await readClipboardText(page)).trim(), { message: '剪贴板内容应等于复制的值' })
    .toBe(expected);
}

/** 在页面上下文里造一个文件并通过 DataTransfer 向目标元素派发 drop 事件（模拟拖拽上传） */
export async function dropFilesOn(
  page: Page,
  selector: string,
  files: Array<{ name: string; mimeType: string; content: string }>
): Promise<void> {
  await page
    .locator(selector)
    .first()
    .evaluate((element, payload) => {
      const dataTransfer = new DataTransfer();
      for (const file of payload) {
        dataTransfer.items.add(new File([file.content], file.name, { type: file.mimeType }));
      }
      element.dispatchEvent(new DragEvent('dragover', { bubbles: true, cancelable: true, dataTransfer }));
      element.dispatchEvent(new DragEvent('drop', { bubbles: true, cancelable: true, dataTransfer }));
    }, files);
}
