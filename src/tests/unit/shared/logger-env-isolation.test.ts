import { describe, it, expect } from 'vitest';
import { spawnSync } from 'child_process';
import path from 'path';

// 机器端（src/machine/*）也复用这个 logger，它启动时只带自己的环境变量，
// 不应该被管理端的环境变量校验（ADMIN_PASSWORD / JWT_SECRET 必填）阻塞。
// 这里在子进程里用最小环境变量加载 logger，避免被当前测试进程已注入的变量干扰。
describe('logger 环境变量隔离', () => {
  it('缺少 ADMIN_PASSWORD / JWT_SECRET 时也能加载 logger', () => {
    const repoRoot = path.resolve(__dirname, '../../../..');

    // logger 加载后会注册一个定时轮转的 setTimeout，必须显式 process.exit
    const script =
      "import('./src/shared/utils/logger.ts').then(() => process.exit(0), (e) => { console.error(e); process.exit(1); })";

    const result = spawnSync(process.execPath, ['--import', 'tsx', '--input-type=module', '-e', script], {
      cwd: repoRoot,
      env: { PATH: process.env.PATH, HOME: process.env.HOME },
      encoding: 'utf8',
      timeout: 60000,
    });

    expect(result.error).toBeUndefined();
    expect(result.stderr).not.toContain('环境变量验证失败');
    expect(result.status).toBe(0);
  });
});
