import { defineConfig, devices } from 'playwright/test';

// 两个真实环境：
// - mobile-chrome：Pixel 7（视口 412×839、安卓 UA、有触摸），测试里不要再覆盖视口
// - desktop-chrome：桌面 UA、1280×720、鼠标 + 物理键盘、无触摸
export default defineConfig({
  testDir: './tests/e2e',
  // 测试机同时跑着别的会话时负载很高，同一条用例的耗时会翻倍（实测「渲染二进制帧」那条
  // 26 秒 → 46 秒）；30 秒会把负载误报成失败。正常负载下最慢的用例也只有十几秒。
  timeout: 90_000,
  expect: { timeout: 5_000 },
  fullyParallel: false,
  workers: 1,
  reporter: [['list']],
  use: {
    trace: 'retain-on-failure',
    video: 'retain-on-failure',
    screenshot: 'only-on-failure',
  },
  projects: [
    {
      name: 'mobile-chrome',
      use: {
        ...devices['Pixel 7'],
        launchOptions: {
          executablePath: '/Applications/Chromium.app/Contents/MacOS/Chromium',
        },
      },
    },
    {
      name: 'desktop-chrome',
      use: {
        ...devices['Desktop Chrome'],
        launchOptions: {
          executablePath: '/Applications/Chromium.app/Contents/MacOS/Chromium',
        },
      },
    },
  ],
});
