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
const SCROLL_PATH = '/tests/e2e/fixtures/chrome-interaction-scroll.html';
const MAIN_PATH = '/tests/e2e/fixtures/chrome-interaction-target.html';

async function remoteActiveElementId(remotePage: any): Promise<string> {
  return remotePage.evaluate(() => (document.activeElement as HTMLElement | null)?.id ?? '');
}

test.describe('PC: chrome-viewer with a desktop browser, mouse and physical keyboard', () => {
  diagnoseViewerOnFailure();
  test.describe.configure({ retries: 1 });
  test.setTimeout(120_000);

  test.beforeEach(({ browserName }, testInfo) => {
    expect(browserName).toBe('chromium');
    test.skip(projectHasTouch(testInfo), '只在 PC（无触摸）项目 desktop-chrome 上运行');
  });

  test('desktop project is a real desktop browser with a usable layout', async ({ viewer }, testInfo) => {
    const { page } = viewer;
    const environment = await page.evaluate(() => ({
      userAgent: navigator.userAgent,
      maxTouchPoints: navigator.maxTouchPoints,
      coarsePointer: window.matchMedia('(pointer: coarse)').matches,
      width: window.innerWidth,
      height: window.innerHeight,
      touchStart: 'ontouchstart' in window,
    }));
    expect(environment.userAgent).not.toMatch(/Android|iPhone|iPad|Mobile/);
    expect(environment.maxTouchPoints).toBe(0);
    expect(environment.touchStart).toBe(false);
    expect(environment.coarsePointer).toBe(false);
    expect([environment.width, environment.height]).toEqual([1280, 720]);
    expect(viewer.input.mode).toBe('mouse');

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
      return {
        documentWidth: document.documentElement.scrollWidth,
        windowWidth: window.innerWidth,
        tabStrip: rect('#tabStrip'),
        toolbar: rect('.toolbar'),
        omnibox: rect('#omnibox'),
        chromeWindow: rect('#chromeWindow'),
      };
    });
    // 桌面布局：没有横向溢出，标签栏在工具栏上方，地址栏占据工具栏的大部分宽度
    expect(layout.documentWidth).toBeLessThanOrEqual(layout.windowWidth);
    expect(layout.tabStrip.height).toBeGreaterThanOrEqual(30);
    expect(layout.toolbar.y).toBeGreaterThanOrEqual(layout.tabStrip.y + layout.tabStrip.height - 1);
    expect(layout.omnibox.width).toBeGreaterThanOrEqual(400);
    expect(layout.chromeWindow.width).toBeGreaterThan(1200);
    await expect(page.locator('.chrome-tab.active')).toContainText('Chrome viewer interaction target');
    console.info('desktop layout', JSON.stringify(layout));
    await snapshot(page, testInfo, 'pc-layout');
  });

  test('left click, double click and right click reach the remote page', async ({ viewer }, testInfo) => {
    const { page, input, remote } = viewer;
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

    const contextAt = await viewer.remoteCenter('#contextTarget');
    await input.rightClick(await viewer.screenPoint(contextAt.x, contextAt.y));
    await expectRemoteText(remotePage, '#contextLog', 'context 2');

    const modifierAt = await viewer.remoteCenter('#modifierClickTarget');
    await input.click(await viewer.screenPoint(modifierAt.x, modifierAt.y), { modifiers: ['Shift'] });
    await expectRemoteText(remotePage, '#modifierLog', 'click Shift');

    await snapshot(page, testInfo, 'pc-mouse-buttons');
  });

  test('a slow pointer movement still reaches the remote page (hover)', async ({ viewer }, testInfo) => {
    const { page, remote } = viewer;
    const remotePage = remote.page;

    // 把鼠标先放到画面左上，再一格一格（每格间隔远大于 viewer 的 24ms 节流窗口）移到悬停目标上
    const start = await viewer.screenPoint(200, 700);
    await page.mouse.move(start.x, start.y);
    const hoverAt = await viewer.remoteCenter('#hoverTarget');
    const target = await viewer.screenPoint(hoverAt.x, hoverAt.y);
    for (let step = 1; step <= 6; step += 1) {
      await page.mouse.move(start.x + ((target.x - start.x) * step) / 6, start.y + ((target.y - start.y) * step) / 6);
      await page.waitForTimeout(60);
    }
    await expectRemoteText(remotePage, '#hoverLog', 'hover inside');

    // 离开目标后远程也要收到"离开"
    const away = await viewer.screenPoint(200, 700);
    for (let step = 1; step <= 6; step += 1) {
      await page.mouse.move(target.x + ((away.x - target.x) * step) / 6, target.y + ((away.y - target.y) * step) / 6);
      await page.waitForTimeout(60);
    }
    await expectRemoteText(remotePage, '#hoverLog', 'hover outside');
    await snapshot(page, testInfo, 'pc-hover');
  });

  test('wheel scrolls the remote page and clicks stay aligned afterwards', async ({ viewer }, testInfo) => {
    const { page, input, remote } = viewer;
    const remotePage = remote.page;
    await remotePage.goto(fixtureUrl(remote, SCROLL_PATH), { waitUntil: 'domcontentloaded' });

    const scrollY = () => remotePage.evaluate(() => window.scrollY);
    await expect.poll(scrollY, { timeout: 10_000 }).toBe(0);
    const middle = await viewer.screenPoint(640, 400);
    for (let wheelIndex = 0; wheelIndex < 4; wheelIndex += 1) {
      await input.wheel(middle, 0, 120);
      await page.waitForTimeout(120);
    }
    await expect.poll(scrollY, { timeout: 10_000 }).toBeGreaterThan(0);
    const afterDown = await scrollY();
    expect(afterDown).toBeLessThanOrEqual(480);

    // 往回滚一格，scrollY 必须变小
    await input.wheel(middle, 0, -120);
    await expect.poll(scrollY, { timeout: 10_000 }).toBeLessThan(afterDown);

    // 一直滚到深处，再隔着画面点深处的按钮
    for (let wheelIndex = 0; wheelIndex < 20; wheelIndex += 1) {
      if ((await scrollY()) >= 1700) break;
      await input.wheel(middle, 0, 120);
      await page.waitForTimeout(120);
    }
    await expect.poll(scrollY, { timeout: 10_000 }).toBeGreaterThanOrEqual(1700);
    const deepAt = await viewer.remoteCenter('#deepButton');
    expect(deepAt.y).toBeGreaterThan(0);
    expect(deepAt.y).toBeLessThan(800);
    await input.click(await viewer.screenPoint(deepAt.x, deepAt.y));
    await expectRemoteText(remotePage, '#deepLog', 'deep clicks 1');
    console.info('scrollY when clicking the deep button', await scrollY());
    await snapshot(page, testInfo, 'pc-wheel-scroll');
  });

  test('drags an element to a new position with the mouse', async ({ viewer }, testInfo) => {
    const { page, input, remote } = viewer;
    const remotePage = remote.page;
    await remotePage.goto(fixtureUrl(remote, EXTRA_PATH), { waitUntil: 'domcontentloaded' });

    const before = await remotePage.evaluate(() => ({
      left: (document.querySelector('#freeDragItem') as HTMLElement).offsetLeft,
      top: (document.querySelector('#freeDragItem') as HTMLElement).offsetTop,
    }));
    expect([before.left, before.top]).toEqual([40, 40]);

    const start = await viewer.remoteCenter('#freeDragItem');
    const from = await viewer.screenPoint(start.x, start.y);
    const to = await viewer.screenPoint(start.x + 200, start.y + 120);
    await input.drag(from, to, {}, 10);
    // mouseup 是 viewer 单向发出的，等远程真的记录到这次抬起再读结果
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
    expect(Math.abs(moved.dx - 200)).toBeLessThanOrEqual(from.tolerance);
    expect(Math.abs(moved.dy - 120)).toBeLessThanOrEqual(from.tolerance);
    expect(moved.releases).toBe(1);
    expect(Math.abs(moved.left - 240)).toBeLessThanOrEqual(from.tolerance);
    expect(Math.abs(moved.top - 160)).toBeLessThanOrEqual(from.tolerance);
    console.info('free drag', JSON.stringify(moved), 'tolerance', from.tolerance);
    await snapshot(page, testInfo, 'pc-drag-move');
  });

  test('completes an HTML5 drag and drop with the mouse', async ({ viewer }, testInfo) => {
    const { page, input, remote } = viewer;
    const remotePage = remote.page;
    await remotePage.goto(fixtureUrl(remote, EXTRA_PATH), { waitUntil: 'domcontentloaded' });

    const source = await viewer.remoteCenter('#dndSource');
    const zone = await viewer.remoteCenter('#dropZone');
    const from = await viewer.screenPoint(source.x, source.y);
    const to = await viewer.screenPoint(zone.x, zone.y);
    await input.down(from);
    await input.moveTo({ x: from.x + 12, y: from.y + 6 }, 3);
    await page.waitForTimeout(150);
    await input.moveTo(to, 12);
    await page.waitForTimeout(250);
    await input.up(to);
    await expectRemoteText(remotePage, '#dndLog', 'dropped HTML5 item #1');
    await snapshot(page, testInfo, 'pc-html5-dnd');
  });

  test('types English and Chinese and forwards arrows, Backspace, Enter, Tab, Ctrl+A and F5', async ({
    viewer,
  }, testInfo) => {
    const { page, input, remote } = viewer;
    const remotePage = remote.page;

    const inputAt = await viewer.remoteCenter('#remote-input');
    const inputPoint = await viewer.screenPoint(inputAt.x, inputAt.y);
    await input.click(inputPoint);
    const remoteValue = () => remoteInputValue(remotePage, '#remote-input');
    const remoteKeyHistory = async () => {
      try {
        return await remotePage.evaluate(() => document.querySelector('#keyHistory')?.textContent ?? '');
      } catch {
        return '';
      }
    };

    // 英文：物理键盘逐键输入
    await page.keyboard.type('alpha');
    await expect.poll(remoteValue, { timeout: 10_000 }).toBe('initialalpha');

    // 中文：输入法上屏走 insertText
    await page.keyboard.insertText('中文');
    await expect.poll(remoteValue, { timeout: 10_000 }).toBe('initialalpha中文');

    // 方向键：左移一格再输入，字符落在倒数第二位；Backspace 删掉它
    await page.keyboard.press('ArrowLeft');
    await page.keyboard.type('X');
    await expect.poll(remoteValue, { timeout: 10_000 }).toBe('initialalpha中X文');
    await page.keyboard.press('Backspace');
    await expect.poll(remoteValue, { timeout: 10_000 }).toBe('initialalpha中文');

    // Enter：按键到达远程页面
    await page.keyboard.press('Enter');
    await expect.poll(remoteKeyHistory, { timeout: 10_000 }).toContain('keydown Enter');

    // Tab：远程焦点移到下一个可聚焦元素
    expect(await remoteActiveElementId(remotePage)).toBe('remote-input');
    await page.keyboard.press('Tab');
    await expect.poll(() => remoteActiveElementId(remotePage), { timeout: 10_000 }).toBe('clickTarget');
    await snapshot(page, testInfo, 'pc-keyboard');

    // Ctrl+A：必须带着修饰键到远程，不能再往输入框里打出一个 a
    await input.click(inputPoint);
    await expect.poll(remoteValue, { timeout: 10_000 }).toBe('initialalpha中文');
    await page.keyboard.press('Control+A');
    await page.waitForTimeout(600);
    expect(await remoteValue()).toBe('initialalpha中文');
    if (process.platform === 'darwin') {
      // 实测：macOS 上的远程 Chrome 收到 Ctrl+A 后既不全选也不动光标（Mac 版 Chrome 的全选是系统级 Cmd+A，
      // 无头模式下 CDP 按键事件触发不了；Ctrl+A 在 Mac 上是回到行首的 emacs 键位）。这里只能断言"没有多出字符"。
      skipStepFor(testInfo, 'Ctrl+A 之后输入替换全部内容：macOS 机器端上全选不生效（见汇报里的产品问题）');
    } else {
      await page.keyboard.type('beta');
      await expect.poll(remoteValue, { timeout: 10_000 }).toBe('beta');
    }

    // F5：按键被转发到远程页面（这台机器的无头远程 Chrome 不处理浏览器级刷新快捷键，页面不会真的刷新，
    // 所以这里只断言转发；"F5 不刷新"作为产品问题单独汇报）
    await page.keyboard.press('F5');
    await expect.poll(remoteKeyHistory, { timeout: 10_000 }).toContain('F5');
    console.info(
      'remote history after F5:',
      await remotePage.evaluate(() => document.querySelector('#historyOutput')?.textContent)
    );
  });

  test('paste and copy through keyboard shortcuts and toolbar buttons', async ({ viewer }, testInfo) => {
    const { page, input, remote } = viewer;
    const remotePage = remote.page;

    const inputAt = await viewer.remoteCenter('#remote-input');
    await input.click(await viewer.screenPoint(inputAt.x, inputAt.y));

    // Cmd+V：本地剪贴板 → 远程焦点位置
    await page.evaluate(() => navigator.clipboard.writeText('PASTE-BY-CMD-V'));
    await page.locator('#inputBridge').focus();
    await page.keyboard.press('Meta+V');
    await expect
      .poll(async () => remoteInputValue(remotePage, '#remote-input'), { timeout: 10_000 })
      .toBe('initialPASTE-BY-CMD-V');
    await expect(page.locator('#clipboardStatus')).toContainText('粘贴成功');

    // Ctrl+V（Windows / Linux 键位）走的是输入桥的 ctrlKey 分支
    await page.evaluate(() => navigator.clipboard.writeText('PASTE-BY-CTRL-V'));
    await page.locator('#inputBridge').focus();
    await page.keyboard.press('Control+V');
    await expect
      .poll(async () => remoteInputValue(remotePage, '#remote-input'), { timeout: 10_000 })
      .toBe('initialPASTE-BY-CMD-VPASTE-BY-CTRL-V');

    // 工具栏「粘贴」按钮
    await page.evaluate(() => navigator.clipboard.writeText('PASTE-BY-BUTTON'));
    await input.tapControl('#pasteRemoteButton');
    await expect
      .poll(async () => remoteInputValue(remotePage, '#remote-input'), { timeout: 10_000 })
      .toContain('PASTE-BY-BUTTON');

    // Cmd+C：远程选区 → 本地剪贴板
    await remotePage.evaluate(() => {
      const textarea = document.querySelector('#copyArea') as HTMLTextAreaElement;
      textarea.focus();
      textarea.setSelectionRange(0, textarea.value.length);
    });
    await expect
      .poll(
        async () =>
          remotePage.evaluate(() => {
            const textarea = document.querySelector('#copyArea') as HTMLTextAreaElement;
            return textarea.selectionEnd - textarea.selectionStart;
          }),
        { timeout: 5_000 }
      )
      .toBeGreaterThan(0);
    await page.evaluate(() => navigator.clipboard.writeText('STALE-LOCAL-CLIPBOARD'));
    await page.locator('#inputBridge').focus();
    await page.keyboard.press('Meta+C');
    await expect(page.locator('#clipboardStatus')).toContainText('复制到本地成功');
    await expect
      .poll(async () => page.evaluate(() => navigator.clipboard.readText()), { timeout: 5_000 })
      .toBe('REMOTE CLIPBOARD PAYLOAD');

    // Cmd+X：剪切远程选区
    await page.locator('#inputBridge').focus();
    await page.keyboard.press('Meta+X');
    await expect(page.locator('#clipboardStatus')).toContainText('剪切到本地成功');
    await expect
      .poll(async () => remotePage.evaluate(() => (document.querySelector('#copyArea') as HTMLTextAreaElement).value), {
        timeout: 10_000,
      })
      .toBe('');
    await snapshot(page, testInfo, 'pc-clipboard');
  });

  test('mouse drives the tab strip, the omnibox and the navigation buttons', async ({ viewer }, testInfo) => {
    const { page, remote } = viewer;
    const remotePage = remote.page;

    // 点「+」新建标签页
    await page.locator('.new-tab').click();
    await expect(page.locator('.chrome-tab.active')).toContainText('about:blank');
    await expect(page.locator('.chrome-tab')).toHaveCount(2);

    // 点地址栏 → 全选 → 输入网址 → 回车
    await page.locator('#omnibox').click();
    await page.keyboard.press('Meta+A');
    await page.keyboard.type(`${fixtureUrl(remote, MAIN_PATH)}?state=PC`);
    await expect(page.locator('#omnibox')).toHaveValue(`${fixtureUrl(remote, MAIN_PATH)}?state=PC`);
    await page.keyboard.press('Enter');
    await expect(page.locator('.chrome-tab.active')).toContainText('Chrome viewer interaction target');
    await expect(page.locator('#urlStatus')).toContainText('state=PC');

    // 地址栏正在输入时，后台标签页一有变化机器端就会推 tabList，viewer 用它同步地址栏；
    // 这时候不能把用户敲了一半的网址冲掉
    await page.locator('#omnibox').click();
    await page.keyboard.press('Meta+A');
    await page.keyboard.type('half-typed');
    await remotePage.goto(fixtureUrl(remote, SCROLL_PATH), { waitUntil: 'domcontentloaded' });
    await expect(page.locator('.chrome-tab').first()).toContainText('scrollable target', { timeout: 10_000 });
    await expect(page.locator('#omnibox')).toHaveValue('half-typed');

    // 点第一个标签页切回去，再点第二个标签页切过来
    await page.locator('.chrome-tab').first().click();
    await expect(page.locator('.chrome-tab.active').first()).toContainText('scrollable target');
    await expect.poll(() => remotePage.evaluate(() => location.search), { timeout: 10_000 }).not.toContain('PC');
    await page.locator('.chrome-tab').nth(1).click();
    await expect(page.locator('#urlStatus')).toContainText('state=PC', { timeout: 10_000 });

    // 导航到第二个地址，用后退 / 前进 / 刷新按钮
    await page.locator('#omnibox').click();
    await page.keyboard.press('Meta+A');
    await page.keyboard.type(`${fixtureUrl(remote, EXTRA_PATH)}`);
    await page.keyboard.press('Enter');
    // urlStatus 在发出导航时就会更新（乐观显示），所以等远程第二个标签页真的加载出新页面再点后退
    // 回车之后导航还没开始时第二个标签页还是 about:blank，等它的地址变过来
    let extraPage: any;
    await expect
      .poll(
        async () => {
          extraPage = (await remote.pages()).find((candidate: any) =>
            candidate.url().includes('chrome-interaction-extra')
          );
          return Boolean(extraPage);
        },
        { timeout: 10_000 }
      )
      .toBe(true);
    const extraReady = async () => {
      try {
        return await extraPage.evaluate(() => Boolean(document.querySelector('#dndSource')));
      } catch {
        return false;
      }
    };
    await expect.poll(extraReady, { timeout: 10_000 }).toBe(true);
    await page.locator('#backButton').click();
    await expect(page.locator('#urlStatus')).toContainText('state=PC', { timeout: 10_000 });
    await page.locator('#forwardButton').click();
    await expect(page.locator('#urlStatus')).toContainText('chrome-interaction-extra.html', { timeout: 10_000 });
    await expect.poll(extraReady, { timeout: 10_000 }).toBe(true);
    await page.locator('#reloadButton').click();
    // 刷新是否生效看远程页面自己的导航类型
    await expect
      .poll(
        async () => {
          try {
            return await extraPage.evaluate(
              () =>
                (performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined)?.type ?? ''
            );
          } catch {
            return '';
          }
        },
        { timeout: 10_000 }
      )
      .toBe('reload');

    // 首页按钮：回到内置交互页
    await page.locator('#homeButton').click();
    await expect(page.locator('#urlStatus')).toContainText('remote-interaction-target.html', { timeout: 10_000 });

    // 点第二个标签页的关闭叉
    await page.locator('.chrome-tab').nth(1).locator('.tab-close').click();
    await expect(page.locator('.chrome-tab')).toHaveCount(1);
    await expect(page.locator('.chrome-tab.active')).toContainText('scrollable target');
    await snapshot(page, testInfo, 'pc-tabs-omnibox');
  });
});
