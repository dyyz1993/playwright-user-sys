import {
  ViewerInput,
  diagnoseViewerOnFailure,
  expect,
  expectRemoteText,
  makeScreenMapper,
  prepareViewerPage,
  remoteText,
  remoteCenterOf,
  remoteInputValue,
  skipStepFor,
  snapshot,
  test,
  trackViewerPage,
  viewerUrlFor,
} from './support/viewer-real-link.js';

// 旧版 H5 viewer（public/browser-viewer）连真实机器端的冒烟。
// 这条路径上 viewer 发的是数字 button（MouseEvent.button 的 0 / 2），是上游 main 丢过按键的地方，留作回归护栏。
// 同时盯着 PC 上的两个老问题不再复发：一次鼠标点击远程只点一次、打字每个字符只出现一次。
test.describe('Legacy H5 viewer against a real machine', () => {
  diagnoseViewerOnFailure();
  test.describe.configure({ retries: 2 });
  test.setTimeout(120_000);

  test('a click and typed text reach the remote page', async ({ context, remote }, testInfo) => {
    const remotePage = remote.page;
    const page = await prepareViewerPage(context, remote);
    trackViewerPage(page);
    await page.goto(viewerUrlFor(remote, '/public/browser-viewer/index.html'));
    await expect
      .poll(
        async () =>
          page.evaluate(() => (document.querySelector('#bv-screen') as HTMLImageElement | null)?.naturalWidth ?? 0),
        { timeout: 15_000 }
      )
      .toBeGreaterThan(0);

    const input = await ViewerInput.create(page);
    const mapPoint = makeScreenMapper(page, '#bv-screen');
    testInfo.annotations.push({ type: 'input-mode', description: input.mode });

    if (input.isTouch) {
      // 手机：底部工具栏出现并显示已连接；切到「直触」模式，手指点哪儿远程就点哪儿
      await expect(page.locator('#bv-mobile-bar')).toBeVisible();
      await expect(page.locator('#bv-mobile-status')).toContainText('已连接');
      const modeButton = page.getByTitle('切换虚拟光标 / 直接触控');
      await modeButton.tap();
      await expect(modeButton).toHaveText('直触');
    }

    // 1. 点远程按钮
    const clickAt = await remoteCenterOf(remotePage, '#clickTarget');
    const clickPoint = await mapPoint(clickAt.x, clickAt.y);
    await input.click(clickPoint);
    // 这条是回归护栏：旧版 viewer 发的数字 button（MouseEvent.button 的 0）不能再被机器端丢掉，
    // 而且一次点击就是远程的一次 click（PC 上原来会变成两次）。
    const remoteClickCount = async () =>
      Number(/clicks (\d+)/.exec((await remoteText(remotePage, '#clickLog')).trim())?.[1] ?? 0);
    await expect.poll(remoteClickCount, { timeout: 10_000 }).toBeGreaterThanOrEqual(1);
    await page.waitForTimeout(600);
    const clickCount = await remoteClickCount();
    console.info(`legacy H5 viewer: one ${input.mode} click produced ${clickCount} remote click(s)`);
    expect(clickCount).toBe(1);
    await snapshot(page, testInfo, `h5-real-click-${input.mode}`);

    // 2. 点远程输入框，再输入文字
    const inputAt = await remoteCenterOf(remotePage, '#remote-input');
    await input.click(await mapPoint(inputAt.x, inputAt.y));
    if (input.isTouch) {
      // 手机：远程键盘面板 → 输入 → 发送（走 input 事件）
      await page.locator('#bv-mobile-bar button[title="远程键盘"]').tap();
      const keyboard = page.locator('#bv-remote-keyboard');
      await expect(keyboard).toBeVisible();
      await keyboard.getByPlaceholder('输入文本后发送到远端').fill('h5中文');
      await keyboard.getByRole('button', { name: '发送' }).click();
    } else {
      // PC：物理键盘的 keydown / keyup 直接转发
      await page.keyboard.type('h5-typed');
    }
    // 远程键盘面板发的 input 带 replace: true（替换焦点元素的全部内容），所以是 h5中文 而不是追加
    const expected = input.isTouch ? 'h5中文' : 'initialh5-typed';
    await expect.poll(async () => remoteInputValue(remotePage, '#remote-input'), { timeout: 10_000 }).toBe(expected);
    await expectRemoteText(remotePage, '#inputValue', `input ${expected}`);
    await snapshot(page, testInfo, `h5-real-input-${input.mode}`);
  });

  // 旧版 viewer 每来一帧就换 img.src，换图到解码完之间 naturalWidth/Height 是 0；
  // 落在这个窗口里的点击原来会被算成 (0, 0)，打到远程页面左上角（chrome-viewer 已修，这里是旧版 viewer 的同款修复）。
  // 用钉住 getter 的办法把这个瞬间变成稳定复现：不用等真实的换帧时机。
  test('a click landing during a frame swap still reaches the remote page', async ({ context, remote }, testInfo) => {
    const remotePage = remote.page;
    const page = await prepareViewerPage(context, remote);
    const traffic = trackViewerPage(page);
    await page.goto(viewerUrlFor(remote, '/public/browser-viewer/index.html'));
    await expect
      .poll(
        async () =>
          page.evaluate(() => (document.querySelector('#bv-screen') as HTMLImageElement | null)?.naturalWidth ?? 0),
        { timeout: 15_000 }
      )
      .toBeGreaterThan(0);

    const input = await ViewerInput.create(page);
    const mapPoint = makeScreenMapper(page, '#bv-screen');
    testInfo.annotations.push({ type: 'input-mode', description: input.mode });
    // 虚拟光标路径（getCoordsFromCursor）没单独覆盖：触摸项目按本文件既有写法切「直触」走 getCoords；
    // 两条路最后都进 getRemoteCoords 的同一个兜底，覆盖一条即覆盖修复本身
    skipStepFor(testInfo, 'getCoordsFromCursor（虚拟光标）单独路径未覆盖，与直触共用 getRemoteCoords 兜底');

    if (input.isTouch) {
      await expect(page.locator('#bv-mobile-bar')).toBeVisible();
      await expect(page.locator('#bv-mobile-status')).toContainText('已连接');
      const modeButton = page.getByTitle('切换虚拟光标 / 直接触控');
      await modeButton.tap();
      await expect(modeButton).toHaveText('直触');
    }

    // 先在画面健康时算好点击点：钉住 getter 之后 makeScreenMapper 也量不到尺寸了
    const clickAt = await remoteCenterOf(remotePage, '#clickTarget');
    const clickPoint = await mapPoint(clickAt.x, clickAt.y);

    // 钉住 #bv-screen 的 naturalWidth / naturalHeight，模拟「img.src 已换成新帧、还没解码完」的瞬间
    await page.evaluate(() => {
      const screen = document.querySelector('#bv-screen') as HTMLImageElement | null;
      if (!screen) throw new Error('viewer screen image not found');
      for (const property of ['naturalWidth', 'naturalHeight'] as const) {
        Object.defineProperty(screen, property, { get: () => 0, configurable: true });
      }
    });

    await input.click(clickPoint);

    // viewer 自己发出的 mousedown / mouseup / click 坐标不能是 (0, 0)（旧代码这里每条都是 0,0）。
    // 帧从浏览器过来到 Playwright 这边有延迟，用 poll 等它们到齐，不能读完立刻断言
    const readSentInputCoords = () =>
      traffic
        .filter((line) => line.startsWith('> events') && /"type":"(mousedown|mouseup|click)"/.test(line))
        .map((line) => {
          const message = JSON.parse(line.slice('> events '.length)) as {
            event?: { data?: { x?: number; y?: number } };
          };
          return message.event?.data ?? {};
        });
    await expect.poll(readSentInputCoords, { timeout: 5_000 }).not.toEqual([]);
    const sentInputCoords = readSentInputCoords();
    for (const coords of sentInputCoords) {
      expect([coords.x ?? 0, coords.y ?? 0]).not.toEqual([0, 0]);
    }

    // 远端按钮的点击计数 +1，而且落点不是 (0, 0)（fixture 会记 "clicks N at X,Y"）
    const remoteClickLog = async () => (await remoteText(remotePage, '#clickLog')).trim();
    await expect
      .poll(async () => /clicks (\d+)/.exec(await remoteClickLog())?.[1] ?? '0', { timeout: 10_000 })
      .not.toBe('0');
    await page.waitForTimeout(600);
    const finalLog = await remoteClickLog();
    console.info(`legacy H5 viewer frame-swap click: ${finalLog} (${sentInputCoords.length} input frames sent)`);
    const landing = /clicks (\d+) at (-?\d+),(-?\d+)/.exec(finalLog);
    if (!landing) throw new Error(`unexpected click log: ${finalLog}`);
    expect(Number(landing[1])).toBe(1);
    expect(Number(landing[2]) === 0 && Number(landing[3]) === 0).toBe(false);

    // 用完把钉住的 getter 删掉：实例上的 own property 一删，原型上的原生实现就回来了
    await page.evaluate(() => {
      const screen = document.querySelector('#bv-screen') as HTMLImageElement | null;
      const pinned = screen as unknown as Record<string, unknown> | null;
      if (pinned) {
        delete pinned.naturalWidth;
        delete pinned.naturalHeight;
      }
    });
    await snapshot(page, testInfo, `h5-real-frame-swap-click-${input.mode}`);
  });
});
