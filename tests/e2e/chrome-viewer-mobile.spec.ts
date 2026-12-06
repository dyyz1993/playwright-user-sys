import {
  diagnoseViewerOnFailure,
  expect,
  expectRemoteText,
  fixtureUrl,
  projectHasTouch,
  remoteInputValue,
  skipStepFor,
  snapshot,
  test,
} from './support/viewer-real-link.js';

const EXTRA_PATH = '/tests/e2e/fixtures/chrome-interaction-extra.html';
const MAIN_PATH = '/tests/e2e/fixtures/chrome-interaction-target.html';

test.describe('手机：chrome-viewer with real touch input on a narrow phone layout', () => {
  diagnoseViewerOnFailure();
  test.describe.configure({ retries: 2 });
  test.setTimeout(120_000);

  test.beforeEach(({ browserName }, testInfo) => {
    expect(browserName).toBe('chromium');
    test.skip(!projectHasTouch(testInfo), '只在手机（有触摸）项目 mobile-chrome 上运行');
  });

  test('phone project is a real touch browser and the narrow layout holds together', async ({ viewer }, testInfo) => {
    const { page } = viewer;
    const environment = await page.evaluate(() => ({
      userAgent: navigator.userAgent,
      maxTouchPoints: navigator.maxTouchPoints,
      coarsePointer: window.matchMedia('(pointer: coarse)').matches,
      noHover: window.matchMedia('(hover: none)').matches,
      width: window.innerWidth,
      height: window.innerHeight,
      touchStart: 'ontouchstart' in window,
    }));
    expect(environment.userAgent).toMatch(/Android/);
    expect(environment.userAgent).not.toMatch(/Windows|Macintosh/);
    expect(environment.maxTouchPoints).toBeGreaterThan(0);
    expect(environment.touchStart).toBe(true);
    expect(environment.coarsePointer).toBe(true);
    expect(environment.noHover).toBe(true);
    // Pixel 7：视口 412×839（屏幕 412×915，去掉浏览器界面的部分）
    expect([environment.width, environment.height]).toEqual([412, 839]);
    expect(viewer.input.mode).toBe('touch');

    const layout = await page.evaluate(() => {
      const rect = (selector: string) => {
        const box = (document.querySelector(selector) as HTMLElement).getBoundingClientRect();
        return {
          x: Math.round(box.x),
          y: Math.round(box.y),
          width: Math.round(box.width),
          height: Math.round(box.height),
        };
      };
      const rail = document.querySelector('.control-rail') as HTMLElement;
      return {
        documentWidth: document.documentElement.scrollWidth,
        windowWidth: window.innerWidth,
        tabStrip: rect('#tabStrip'),
        toolbar: rect('.toolbar'),
        omnibox: rect('#omnibox'),
        screen: rect('#screen'),
        railColumns: getComputedStyle(rail).gridTemplateColumns.split(' ').length,
        chromeWindow: rect('#chromeWindow'),
      };
    });
    console.info('phone layout', JSON.stringify(layout));
    // 窄屏布局：没有横向溢出，地址栏在工具栏里，标签栏在工具栏上方，控制区是单列
    expect(layout.documentWidth).toBeLessThanOrEqual(layout.windowWidth);
    expect(layout.omnibox.x).toBeGreaterThanOrEqual(layout.toolbar.x);
    expect(layout.omnibox.x + layout.omnibox.width).toBeLessThanOrEqual(layout.toolbar.x + layout.toolbar.width + 1);
    expect(layout.toolbar.y).toBeGreaterThanOrEqual(layout.tabStrip.y + layout.tabStrip.height - 1);
    expect(layout.railColumns).toBe(1);
    expect(layout.screen.x).toBeGreaterThanOrEqual(0);
    expect(layout.screen.x + layout.screen.width).toBeLessThanOrEqual(layout.windowWidth);
    await expect(page.locator('.chrome-tab.active')).toContainText('Chrome viewer interaction target');
    await snapshot(page, testInfo, 'phone-layout-top');
    await page.locator('.control-rail').scrollIntoViewIfNeeded();
    await snapshot(page, testInfo, 'phone-layout-rail');
    await page.locator('#screen').scrollIntoViewIfNeeded();
  });

  // 手机窄屏下工具栏分两行：按钮一行，地址栏独占一行（styles.css 末尾的媒体查询）。
  // 地址栏要放得下手指、看得清网址；Go / 缩放 / 全屏按钮不能被挤出屏幕；状态栏的 URL 不能被截掉。
  test('the address bar is wide enough to type in on a phone', async ({ viewer }, testInfo) => {
    const { page } = viewer;
    const layout = await page.evaluate(() => {
      type Box = { x: number; y: number; bottom: number; right: number; width: number };
      const box = (element: Element): Box => {
        const rect = element.getBoundingClientRect();
        return {
          x: Math.round(rect.x),
          y: Math.round(rect.y),
          bottom: Math.round(rect.bottom),
          right: Math.round(rect.right),
          width: Math.round(rect.width),
        };
      };
      const toolbarBox = box(document.querySelector('.toolbar') as HTMLElement);
      const buttons = (Array.from(document.querySelector('.toolbar')?.children ?? []) as HTMLElement[]).filter(
        (child) => !child.classList.contains('omnibox')
      );
      return {
        windowWidth: window.innerWidth,
        toolbar: toolbarBox,
        omnibox: box(document.querySelector('#omniboxForm') as HTMLElement),
        omniboxInput: box(document.querySelector('#omnibox') as HTMLElement),
        goButton: box(document.querySelector('#goButton') as HTMLElement),
        buttonsBottom: Math.max(...buttons.map((button) => box(button).bottom)),
        buttonsOutsideToolbar: buttons
          .filter((button) => {
            const rect = box(button);
            return rect.x < toolbarBox.x || rect.right > toolbarBox.right;
          })
          .map((button) => button.id),
        statusbar: box(document.querySelector('.statusbar') as HTMLElement),
        url: box(document.querySelector('#urlStatus') as HTMLElement),
      };
    });
    console.info('phone address bar layout', JSON.stringify(layout));
    // 地址栏够宽，输入框本身也够宽（Go 按钮占掉的那部分不算）
    expect(layout.omnibox.width).toBeGreaterThanOrEqual(200);
    expect(layout.omniboxInput.width).toBeGreaterThanOrEqual(160);
    // 地址栏独占一行：在所有按钮的下面，左右都不超出工具栏
    expect(layout.omnibox.y).toBeGreaterThanOrEqual(layout.buttonsBottom - 1);
    expect(layout.omnibox.x).toBeGreaterThanOrEqual(layout.toolbar.x);
    expect(layout.omnibox.right).toBeLessThanOrEqual(layout.toolbar.right);
    // 没有按钮被挤出工具栏（挤出去的会被窗口的 overflow: hidden 裁掉，手指点不到）
    expect(layout.buttonsOutsideToolbar).toEqual([]);
    expect(layout.goButton.right).toBeLessThanOrEqual(layout.windowWidth);
    // 状态栏里的 URL 完整可见
    expect(layout.url.right).toBeLessThanOrEqual(layout.statusbar.right);
    expect(layout.url.right).toBeLessThanOrEqual(layout.windowWidth);
    expect(layout.url.width).toBeGreaterThanOrEqual(80);
    await snapshot(page, testInfo, 'phone-address-bar');
  });

  test('a finger tap and a double tap click remote buttons', async ({ viewer }, testInfo) => {
    const { input, remote } = viewer;
    const remotePage = remote.page;

    const clickAt = await viewer.remoteCenter('#clickTarget');
    const clickPoint = await viewer.screenPoint(clickAt.x, clickAt.y);
    await input.click(clickPoint);
    await expectRemoteText(remotePage, '#clickLog', 'clicks 1');
    await input.click(clickPoint);
    await expectRemoteText(remotePage, '#clickLog', 'clicks 2');

    const doubleAt = await viewer.remoteCenter('#doubleClickTarget');
    await input.doubleClick(await viewer.screenPoint(doubleAt.x, doubleAt.y));
    await expectRemoteText(remotePage, '#doubleLog', 'double 2');

    await snapshot(viewer.page, testInfo, 'phone-tap');
  });

  test('pressing and dragging moves an element to a new position', async ({ viewer }, testInfo) => {
    const { input, remote } = viewer;
    const remotePage = remote.page;
    await remotePage.goto(fixtureUrl(remote, EXTRA_PATH), { waitUntil: 'domcontentloaded' });

    const start = await viewer.remoteCenter('#freeDragItem');
    const from = await viewer.screenPoint(start.x, start.y);
    const to = await viewer.screenPoint(start.x + 200, start.y + 120);
    // 手指按在元素上，慢慢拖到新位置再抬起（每一步间隔大于 viewer 的 24ms 节流窗口）
    await input.drag(from, to, {}, 12);

    const readDrag = () =>
      remotePage.evaluate(() => {
        const item = document.querySelector('#freeDragItem') as HTMLElement;
        const match = /moved (-?\d+),(-?\d+) #(\d+)/.exec(document.querySelector('#freeDragLog')?.textContent ?? '');
        return {
          log: document.querySelector('#freeDragLog')?.textContent ?? '',
          dx: Number(match?.[1] ?? NaN),
          dy: Number(match?.[2] ?? NaN),
          releases: Number(match?.[3] ?? 0),
          left: item.offsetLeft,
          top: item.offsetTop,
        };
      });
    await expect.poll(async () => (await readDrag()).releases, { timeout: 10_000 }).toBe(1);
    const moved = await readDrag();
    console.info('phone free drag', JSON.stringify(moved), 'tolerance', from.tolerance, 'scale', from.scale);
    expect(Math.abs(moved.dx - 200)).toBeLessThanOrEqual(from.tolerance);
    expect(Math.abs(moved.dy - 120)).toBeLessThanOrEqual(from.tolerance);
    expect(Math.abs(moved.left - 240)).toBeLessThanOrEqual(from.tolerance);
    expect(Math.abs(moved.top - 160)).toBeLessThanOrEqual(from.tolerance);
    await snapshot(viewer.page, testInfo, 'phone-drag-move');
  });

  test('a finger drag moves a slider and commits its value', async ({ viewer }, testInfo) => {
    const { input, remote } = viewer;
    const remotePage = remote.page;

    const sliderStart = await viewer.remoteCenter('#sliderThumb');
    const from = await viewer.screenPoint(sliderStart.x, sliderStart.y);
    const to = await viewer.screenPoint(sliderStart.x + 176, sliderStart.y);
    await input.drag(from, to, {}, 10);
    await expectRemoteText(remotePage, '#sliderLog', 'value ');
    const sliderValue = Number.parseInt(
      (await remotePage.evaluate(() => document.querySelector('#sliderLog')?.textContent ?? '')).replace(/[^\d]/g, ''),
      10
    );
    console.info('phone slider value', sliderValue, 'tolerance', from.tolerance);
    expect(sliderValue).toBeGreaterThanOrEqual(45);
    expect(sliderValue).toBeLessThanOrEqual(65);
    await snapshot(viewer.page, testInfo, 'phone-slider');
  });

  test('the tab strip, the omnibox and the toolbar work by touch', async ({ viewer }, testInfo) => {
    const { page, input, remote } = viewer;
    const remotePage = remote.page;

    // 手指点「+」新建标签页
    await input.tapControl('.new-tab');
    await expect(page.locator('.chrome-tab.active')).toContainText('about:blank');
    await expect(page.locator('.chrome-tab')).toHaveCount(2);

    // 点地址栏，全选原有的 about:blank，用软键盘逐字敲网址，回车
    // （测试机是 macOS，viewer 浏览器里的全选是 Cmd+A）
    await input.tapControl('#omnibox');
    await page.keyboard.press('Meta+A');
    await page.keyboard.type(`${fixtureUrl(remote, MAIN_PATH)}?state=PHONE`);
    await expect(page.locator('#omnibox')).toHaveValue(`${fixtureUrl(remote, MAIN_PATH)}?state=PHONE`);
    await page.keyboard.press('Enter');
    await expect(page.locator('.chrome-tab.active')).toContainText('Chrome viewer interaction target', {
      timeout: 10_000,
    });
    await expect(page.locator('#urlStatus')).toContainText('state=PHONE');
    await snapshot(viewer.page, testInfo, 'phone-omnibox');

    // 导航到第二个地址，然后用手指点工具栏的后退 / 前进 / 刷新
    await input.tapControl('#omnibox');
    // 全选地址栏里原有的网址（测试机是 macOS，viewer 浏览器里全选是 Cmd+A）
    await page.keyboard.press('Meta+A');
    await page.keyboard.type(fixtureUrl(remote, EXTRA_PATH));
    await expect(page.locator('#omnibox')).toHaveValue(fixtureUrl(remote, EXTRA_PATH));
    await page.keyboard.press('Enter');
    const extraReady = async () => {
      try {
        const extraPage = (await remote.pages()).find((candidate: any) =>
          candidate.url().includes('chrome-interaction-extra')
        );
        return Boolean(extraPage && (await extraPage.evaluate(() => Boolean(document.querySelector('#dndSource')))));
      } catch {
        return false;
      }
    };
    await expect.poll(extraReady, { timeout: 10_000 }).toBe(true);

    // 手机上这个页面在第二个标签页里，按地址找到它再读历史记录
    const phoneHistory = async () => {
      try {
        const phonePage = (await remote.pages()).find((candidate: any) => candidate.url().includes('state=PHONE'));
        return await phonePage.evaluate(() => document.querySelector('#historyOutput')?.textContent ?? '');
      } catch {
        return '';
      }
    };
    // 后退 / 前进是否生效以远程页面自己的地址为准。viewer 的状态栏在"刚导航完就立刻后退"时
    // 可能被紧随其后推来的 tabList 改回旧地址（见汇报里的产品问题），所以这里不断言它。
    const secondTabUrlIs = (fragment: string) =>
      remote
        .pages()
        .then((pages) => pages.some((candidate: any) => candidate.url().includes(fragment)))
        .catch(() => false);
    await input.tapControl('#backButton');
    await expect.poll(() => secondTabUrlIs('state=PHONE'), { timeout: 10_000 }).toBe(true);
    await expect.poll(phoneHistory, { timeout: 10_000 }).toContain('state PHONE reload 0');
    await input.tapControl('#forwardButton');
    await expect.poll(extraReady, { timeout: 10_000 }).toBe(true);
    await input.tapControl('#backButton');
    await expect.poll(() => secondTabUrlIs('state=PHONE'), { timeout: 10_000 }).toBe(true);
    await input.tapControl('#reloadButton');
    await expect.poll(phoneHistory, { timeout: 10_000 }).toContain('state PHONE reload 1');
    await snapshot(viewer.page, testInfo, 'phone-toolbar');

    // 点第一个标签页切回去，再点第二个标签页的关闭叉
    await input.tapControl('.chrome-tab >> nth=0');
    await expect(page.locator('.chrome-tab.active')).toContainText('Chrome viewer interaction target');
    await expect
      .poll(async () => remotePage.evaluate(() => location.search), { timeout: 10_000 })
      .not.toContain('PHONE');
    await input.tapControl('.chrome-tab >> nth=1 >> .tab-close');
    await expect(page.locator('.chrome-tab')).toHaveCount(1, { timeout: 10_000 });
    await expect(page.locator('.chrome-tab.active')).toContainText('Chrome viewer interaction target');
    await snapshot(viewer.page, testInfo, 'phone-tabs');
  });

  test('Chinese IME composition and the on-screen insert box reach the remote field', async ({ viewer }, testInfo) => {
    const { page, input, remote } = viewer;
    const remotePage = remote.page;
    if (input.mode !== 'touch') {
      skipStepFor(testInfo, '输入法合成路径由手机项目的软键盘驱动');
      return;
    }

    // 手指点远程输入框，让它获得焦点（viewer 同时把焦点放进隐藏的输入桥）
    const inputAt = await viewer.remoteCenter('#remote-input');
    await input.click(await viewer.screenPoint(inputAt.x, inputAt.y));
    const remoteValue = () => remoteInputValue(remotePage, '#remote-input');

    // 软键盘英文键：逐字上屏
    await page.keyboard.type('mob');
    await expect.poll(remoteValue, { timeout: 10_000 }).toBe('initialmob');

    // 输入法：先合成拼音，再提交中文（compositionstart → compositionend）
    await input.commitImeComposition('zhongwen', '中文');
    await expect(page.locator('#inputStatus')).toContainText('中文输入已发送');
    await expect.poll(remoteValue, { timeout: 10_000 }).toBe('initialmob中文');

    // 控制区的可见输入框 +「插入」按钮
    await page.locator('#visibleInput').fill('可见输入');
    await input.tapControl('#insertTextButton');
    await expect(page.locator('#inputStatus')).toContainText('插入已发送');
    await expect.poll(remoteValue, { timeout: 10_000 }).toBe('initialmob中文可见输入');
    await snapshot(viewer.page, testInfo, 'phone-ime');
  });
});
